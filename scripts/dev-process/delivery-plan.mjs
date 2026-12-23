// Reads an issue's delivery plan (the table under "## Delivery plan" in its spec,
// https://github.com/aellington89/dev_process/blob/main/templates/issue-spec.md) and counts the
// parts of it that have merged, so check-pr.mjs can hold a "Closes" line until the last part
// (https://github.com/aellington89/dev_process/blob/main/standards/pull-requests.md#parts) and
// require each part's pull request to state its part. It also finds the row a description states, or
// a sub-issue's row in its parent's plan, and adds a merged pull request to its "Merged PR" cell.

const CLOSES = /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s+#(\d+)/gi
const PART_OF = /\bpart of\s+#(\d+)/gi
// "Part 8a of #7's delivery plan", where "delivery plan" or "#7's delivery plan" can be a link, and
// any of it can be in emphasis: a GAP between words takes the marks and the link's bracket. An
// underscore on either side is emphasis too, so \b, which takes it for a letter, won't do.
const GAP = /[*_]*\s+[*_[]*/.source
const STATED_PART = new RegExp(
  [
    /(?<![a-z\d])part/.source,
    /([a-z\d](?:[\w.-]*[a-z\d])?)/.source,
    'of',
    /#(\d+)[*_]*['’]s/.source,
    'delivery',
    /plan(?![a-z\d])/.source,
  ].join(GAP),
  'gi',
)
// A code span: a run of backticks, not after a backslash, to the next run as long. It stays in its
// block, so the text is split first, at each blank line, list item, heading, and table row.
const CODE_SPAN = /(?<!`|(?<!\\)(?:\\\\)*\\)(`+)(?!`)[\s\S]*?(?<!`)\1(?!`)/g
const NEW_BLOCK =
  /\n(?=[ \t]*(?:\r?\n|\||#{1,6}[ \t]|(?:[-*+]|\d+[.)])[ \t]))|(?<=^ {0,3}#{1,6}[ \t].*\r?)\n/m

/**
 * The text without its HTML comments (template guidance, hidden from readers). Removing a comment
 * can join the text around it into a new one ("<!-<!-- x -->-"), so it scans again until none
 * is left; a "<!--" with no closing "-->" stays, as it renders as text.
 */
export function withoutComments(text) {
  let current = text
  for (;;) {
    let out = ''
    let from = 0
    for (;;) {
      const open = current.indexOf('<!--', from)
      const close = open === -1 ? -1 : current.indexOf('-->', open + 4)
      if (close === -1) break
      out += current.slice(from, open)
      from = close + 3
    }
    out += current.slice(from)
    if (out === current) return out
    current = out
  }
}

const visible = (text) => withoutComments(text).replace(/\r\n/g, '\n')

const issuesIn = (body, line) => [
  ...new Set([...visible(body).matchAll(line)].map((match) => Number(match[1]))),
]

/** The issues a pull request's description says it closes ("Closes #7"), in order. */
export const closedIssues = (body) => issuesIn(body, CLOSES)

/** The issues a pull request's description says it's part of ("Part of #7"), in order. */
export const partOfIssues = (body) => issuesIn(body, PART_OF)

// The text with each HTML comment and fenced code block, line breaks included, replaced by as many
// spaces, so what's left keeps its position. A code block that never closes runs to the end. One in
// a list item closes at any indent, and ends with the item, at the first line that isn't indented.
// It opens on the item's own line, or below it, indented as far as the item's text, with only
// indented and blank lines between. A line of only dashes or asterisks is a rule, not an item.
const FENCE = /(`{3,}(?=[^`\n]*$)|~{3,})[\s\S]*?/.source
const below = (marker, indent) =>
  `(?<=^(?![-* \\t]+$)${marker}[ \\t].*\\r?\\n(?:(?:[ \\t].*)?\\r?\\n)*)${indent}`
const IN_ITEM = [
  /^ {0,3}(?:(?:[-*+]|\d+[.)])[ \t]+)+/.source,
  below('[-*+]', ' {2,3}'),
  below('(?: [-*+]|\\d[.)])', ' {3}'),
].join('|')
const HIDDEN = new RegExp(
  [
    /<!--[\s\S]*?-->/.source,
    `(?:${IN_ITEM})${FENCE}${/(?:^[ \t]+\1[`~]*[ \t]*$|^(?=\S)|(?![\s\S]))/.source}`,
    `^ {0,3}${FENCE}${/(?:^ {0,3}\2[`~]*[ \t]*$|(?![\s\S]))/.source}`,
  ].join('|'),
  'gm',
)
const blanked = (text) => text.replace(HIDDEN, (hidden) => ' '.repeat(hidden.length))

// The cells of the table row at `from` in `body`, where `line` is its blanked text. A pipe after a
// backslash is part of its cell. `start` and `end` hold the cell's text, or the place for it when
// it's empty, and `close` is where the cell ends, at its closing pipe.
function cellsOf(body, line, from) {
  const last = line.trimEnd().length
  const pipes = [...line.matchAll(/(?<!\\)\|/g)].map((match) => match.index)
  if (pipes.at(-1) !== last - 1) pipes.push(last)
  return pipes.slice(1).map((close, i) => {
    const open = pipes[i] + 1
    const inside = line.slice(open, close)
    const text = inside.trim()
    const lead = text ? inside.search(/\S/) : Number(body[from + open] === ' ')
    const start = from + open + lead
    const end = start + text.length
    return { text: withoutComments(body.slice(start, end)), start, end, close: from + close }
  })
}

/**
 * The delivery plan's table in an issue's body, or null when it has none:
 * { lines, columns, rows }. `lines` is every line of the table, the header first, and `rows` the
 * ones that plan a pull request, without the delimiter row and the template's placeholder. Each is
 * a list of cells ({ text, start, end, close }, positions in `body`). `columns` has the index of
 * the part, merged (-1 when the plan has no such column), and pullRequest cells.
 */
export function planTable(body) {
  const lines = []
  let from = 0
  let inPlan = false
  for (const line of blanked(body).split('\n')) {
    const text = line.trim()
    if (inPlan) {
      if (/^##\s/.test(text)) break
      if (text.startsWith('|')) lines.push(cellsOf(body, line, from))
      else if (lines.length) break
    } else inPlan = /^##\s+delivery plan$/i.test(text)
    from += line.length + 1
  }
  if (lines.length < 2) return null

  const column = (name) => lines[0].findIndex((cell) => cell.text.toLowerCase() === name)
  const merged = column('merged pr')
  // With no header of its own, Part is the first column and Pull request the second, not counting
  // Merged PR.
  const others = [...lines[0].keys()].filter((index) => index !== merged)
  const part = column('part') === -1 ? others[0] : column('part')
  const named = column('pull request')
  const pullRequest = named === -1 ? (others[1] ?? others[0]) : named
  const rows = lines.slice(1).filter((cells) => {
    const text = cells[pullRequest]?.text
    return text && !/^<[^>]*>$/.test(text) && !isDelimiter(cells)
  })
  return { lines, columns: { part, merged, pullRequest }, rows }
}

const isDelimiter = (cells) => cells.every((cell) => /^:?-*:?$/.test(cell.text))

// Whether a "Merged PR" cell, which a short row doesn't have, has no pull request yet.
const isWaiting = (cell) => !cell?.text || /^not yet$/i.test(cell.text)

/**
 * The parts a pull request's description states, as "Part 8a of #7's delivery plan": a Map from
 * each issue's number to its parts, in order. One in a comment, a fenced code block, or a code
 * span doesn't count.
 *
 * A few rare shapes are read differently from how GitHub renders them. One in an indented code
 * block counts. One is missed between two stray backticks that only a blockquote, a rule, or a
 * heading's underline keeps apart, and between a "<!--" and a "-->" that are each in a code span.
 */
export function statedParts(body) {
  const stated = new Map()
  const blocks = blanked(body).split(NEW_BLOCK)
  const text = blocks.map((block) => block.replace(CODE_SPAN, '`')).join('\n')
  for (const [, part, issue] of text.matchAll(STATED_PART)) {
    const parts = stated.get(Number(issue)) ?? []
    if (!parts.some((other) => samePart(other, part))) parts.push(part)
    stated.set(Number(issue), parts)
  }
  return stated
}

// The part a row's Part cell names, without emphasis or code marks, which a stated part leaves out
// too. An underscore between letters or digits isn't a mark.
const MARKS = /[*`]+|(?<![a-z\d])_+|_+(?![a-z\d])/gi
const partName = ({ part }, row) => (row[part]?.text ?? '').replace(MARKS, '')

const samePart = (a, b) => a.toLowerCase() === b.toLowerCase()

/**
 * The index in `rows` of planTable's `table` for the part a pull request states, given the parts
 * statedParts found for the plan's issue, `number`. With none stated, it's the only row of a
 * one-row plan. Throws when that doesn't settle on one row, or the row is a sub-issue's, which has
 * pull requests of its own.
 */
export function partRow(table, stated = [], number) {
  const row = statedRow(table, stated)
  const subIssue = subIssueOf(table, table.rows[row], number)
  if (subIssue === null) return row
  const part = partName(table.columns, table.rows[row])
  throw new Error(`part ${part} is sub-issue #${subIssue}, which has its own pull requests`)
}

function statedRow({ rows, columns }, stated) {
  const parts = rows.map((row) => partName(columns, row))
  if (stated.length > 1) {
    throw new Error(`the description states parts ${stated.join(' and ')}, not one`)
  }
  const [part] = stated
  if (!part) {
    if (rows.length === 1) return 0
    throw new Error(`the description doesn't state its part (the plan has ${parts.join(', ')})`)
  }
  const matches = [...parts.keys()].filter((index) => samePart(parts[index], part))
  if (matches.length > 1) throw new Error(`the plan has ${matches.length} rows for part ${part}`)
  if (!matches.length) {
    throw new Error(`the plan has no part ${part} (it has ${parts.join(', ')})`)
  }
  return matches[0]
}

/**
 * What's wrong with the part a pull request states for issue #<number>, given the parts statedParts
 * found: { errors, warnings }. It must state one, unless it `closes` an issue whose plan has one
 * row or none. A parent issue has no pull request of its own, so naming one is the only error.
 * `table` is planTable's, or undefined when the plan couldn't be read, which leaves only the
 * wording to check. `pr` is the pull request's own number, when it has one.
 */
export function partProblems(number, { table, closes = false, stated = [], pr }) {
  const errors = []
  const warnings = []
  const { rows, columns } = table ?? { rows: [] }
  const plan = `#${number}'s delivery plan`
  const subIssues = new Set(rows.map((row) => subIssueOf(table, row, number)).filter(Boolean))
  const list = [...subIssues].map((issue) => `#${issue}`).join(', ')
  if (isParentPlan(table, number)) {
    errors.push(
      `#${number} is a parent issue, which its sub-issues deliver: name the one this pull request ` +
        `delivers instead (${list})`,
    )
    return { errors, warnings }
  }
  if (subIssues.size) {
    warnings.push(
      `${plan} mixes parts and sub-issues, so it's read as a plan of parts, and its last part ` +
        `can't close #${number}: move the sub-issue rows out of it (${list})`,
    )
  }
  if (table !== undefined && !rows.length && !closes) {
    warnings.push(`#${number} has no delivery plan, so the part wasn't checked against it`)
  }
  const needed = !closes || rows.length > 1
  if (stated.length > 1) {
    errors.push(
      `state one part of #${number}, not ${stated.join(' and ')}: refer to another part by its ` +
        'pull request number',
    )
  } else if (needed && rows.length && columns.part === columns.pullRequest) {
    errors.push(`${plan} has no Part column, so its parts can't be stated: add one`)
  } else if (!stated.length) {
    const parts = rows.map((row) => partName(columns, row)).join(', ')
    if (needed) {
      errors.push(
        `the description must state the part it delivers, as "Part <part> of ${plan}"` +
          (parts && ` (the plan has ${parts})`),
      )
    }
  } else if (rows.length) {
    try {
      const listed = rows[partRow(table, stated, number)][columns.merged]?.text ?? ''
      const others = [...listed.matchAll(/(?<![\w./-])#(\d+)/g)].filter((m) => Number(m[1]) !== pr)
      if (others.length) {
        warnings.push(
          `part ${stated[0]} of #${number} already lists ${others.map((m) => m[0]).join(', ')}, so ` +
            'check that this is the right part',
        )
      }
    } catch (error) {
      errors.push(`${plan}: ${error.message}`)
    }
  }
  return { errors, warnings }
}

/**
 * The number of the sub-issue that `row`, one of planTable's `rows`, stands for in a parent issue's
 * plan, or null when it's a part's: a sub-issue's "Pull request" cell starts with its number. One
 * that starts with the plan's own issue, `number`, is a part's.
 */
export function subIssueOf({ columns }, row, number) {
  const match = row[columns.pullRequest].text.match(/^[*_[]*#(\d+)/)
  return match && Number(match[1]) !== number ? Number(match[1]) : null
}

/** Whether `table`, planTable's for issue `number`, is a parent's: every row is a sub-issue's. */
export const isParentPlan = (table, number) =>
  Boolean(table?.rows.length) && table.rows.every((row) => subIssueOf(table, row, number) !== null)

/** The index in `rows` of the one for sub-issue `issue`, or -1. Throws when there are several. */
export function subIssueRow(table, issue) {
  const matches = [...table.rows.keys()].filter((i) => subIssueOf(table, table.rows[i]) === issue)
  if (matches.length > 1) throw new Error(`the plan has ${matches.length} rows for #${issue}`)
  return matches[0] ?? -1
}

/**
 * The body with merged pull request `pr` in the "Merged PR" cell of the plan's row at index `row`
 * (of planTable's `rows`), after any already there. A plan with no such column gets one, after
 * Part, that reads "Not yet" in every other row. Nothing else changes, and a number already there
 * isn't added again. Throws when there's no such row or cell, or `pr` isn't a number.
 *
 * With `soFar`, for a sub-issue with more to come, the cell ends in "so far". Without it, that
 * ending goes, and it never comes back, since runs can finish out of order.
 */
export function addMergedPr(body, row, pr, { soFar = false } = {}) {
  if (!Number.isInteger(pr) || pr < 1) throw new Error(`${pr} isn't a pull request number`)
  let table = planTable(body)
  if (!table) throw new Error('it has no delivery plan')
  if (table.columns.merged === -1) {
    body = withMergedColumn(body, table)
    table = planTable(body)
  }
  if (!table.rows[row]) throw new Error(`its delivery plan has no row ${row + 1}`)
  const cell = table.rows[row][table.columns.merged]
  if (!cell) throw new Error(`row ${row + 1} of its delivery plan has no Merged PR cell`)
  const waiting = isWaiting(cell)
  const text = waiting ? '' : body.slice(cell.start, cell.end)
  const listed = text.replace(/\s+so far$/i, '')
  const has = new RegExp(`(?<![\\w./-])#${pr}(?!\\d)`).test(cell.text)
  const numbers = has ? listed : [listed, `#${pr}`].filter(Boolean).join(', ')
  const ending = soFar && (waiting || listed !== text) ? ' so far' : ''
  return body.slice(0, cell.start) + numbers + ending + body.slice(cell.end)
}

function withMergedColumn(body, { lines, columns }) {
  let out = ''
  let from = 0
  for (const [index, cells] of lines.entries()) {
    const part = cells[columns.part]
    if (!part) continue
    const text =
      index === 0 ? 'Merged PR' : index === 1 && isDelimiter(cells) ? '---------' : 'Not yet'
    out += `${body.slice(from, part.close)}| ${text} `
    from = part.close
  }
  return out + body.slice(from)
}

/**
 * What's wrong with a "Closes #<number>" line, given planTable's `table` for the issue and how many
 * merged pull requests say "Part of #<number>": every part before the last must have merged. Parts
 * can merge out of order, so it names the ones whose Merged PR cell reads "Not yet", or is blank or
 * missing. When none is, it gives the count instead, and a plan with no such column goes by
 * position. A parent issue's plan has no parts to wait for: partProblems refuses it.
 */
export function closingProblems(number, table, merged) {
  const { rows, columns } = table ?? { rows: [] }
  const before = rows.length - 1
  if (before < 1 || merged >= before || isParentPlan(table, number)) return []
  const problem = (why) => [
    `"Closes #${number}" is too early: ${why}. Say "Part of #${number}", ` +
      `or update the plan in #${number} if it's out of date`,
  ]
  const hasColumn = columns.merged !== -1
  const waiting = hasColumn
    ? rows.slice(0, before).filter((row) => isWaiting(row[columns.merged]))
    : rows.slice(merged, before)
  if (!waiting.length) {
    const say = merged === 1 ? 'request says' : 'requests say'
    const parts = before === 1 ? 'part' : 'parts'
    return problem(
      `only ${merged} merged pull ${say} "Part of #${number}", and its delivery plan has ` +
        `${before} ${parts} before the last`,
    )
  }

  // A row can be a paragraph; its first clause names it, without its bold marks, which can hide
  // where the clause ends. Those in a code span aren't marks.
  const short = (text) => {
    const plain = text.replace(/(`[^`]*`)|\*\*|__/g, '$1')
    const clause = plain.split(/[.:;]\s/)[0].replace(/[.:;]$/, '')
    return clause.length > 60 ? `${clause.slice(0, 59).trimEnd()}…` : clause
  }
  // With no Part column, planTable can take the Pull request column for it, which names no part.
  const namesParts = columns.part !== columns.pullRequest
  const names = waiting.map((row) => {
    const part = (namesParts && partName(columns, row)) || rows.indexOf(row) + 1
    return `${part} (${short(row[columns.pullRequest].text)})`
  })
  const one = names.length === 1
  const state = hasColumn
    ? `${one ? 'reads' : 'read'} "Not yet"`
    : `${one ? "hasn't" : "haven't"} merged`
  return problem(
    `${one ? 'part' : 'parts'} ${names.join(', ')} ${state}, and only the last of the ` +
      `${rows.length} parts in #${number}'s delivery plan closes it`,
  )
}

/**
 * How many merged pull requests in `repo` say "Part of #<number>", from the issue's timeline,
 * where each one that mentions the issue appears as a cross-reference. `api` is github(token).
 */
export async function mergedParts(api, repo, number) {
  const parts = new Set()
  for (let page = 1; ; page++) {
    const path = `/repos/${repo}/issues/${number}/timeline?per_page=100&page=${page}`
    const events = await api('GET', path)
    for (const event of events) {
      const source = event.event === 'cross-referenced' ? event.source?.issue : null
      if (!source?.pull_request?.merged_at) continue
      if (!source.repository_url?.toLowerCase().endsWith(`/repos/${repo}`.toLowerCase())) continue
      if (partOfIssues(source.body ?? '').includes(number)) parts.add(source.number)
    }
    if (events.length < 100) return parts.size
  }
}
