#!/usr/bin/env node
// Records a merged pull request in the delivery plan of each issue its title names: its number
// goes in the "Merged PR" cell of the row for the part its description states
// (https://github.com/aellington89/dev_process/blob/main/standards/pull-requests.md#parts). When
// the issue is a sub-issue, the number also goes in its row of its parent's plan. It skips a pull
// request that isn't an issue's, or that merged into another branch than the default.
//
// In CI, it reads the pull_request event ($GITHUB_EVENT_PATH) and calls the GitHub API with
// $GITHUB_TOKEN:
//   node scripts/dev-process/record-merge.mjs
// To see the rows it would change, without writing (it reads the issues with $GITHUB_TOKEN, or
// else gh's github.com login):
//   node scripts/dev-process/record-merge.mjs --event <file> --dry-run
//
// Exits 1 when it couldn't record the pull request in an issue, or confirm that it did, and says
// what to do by hand.

import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import {
  addMergedPr,
  closedIssues,
  partRow,
  planTable,
  statedParts,
  subIssueRow,
} from './delivery-plan.mjs'
import { github, localCredentials } from './github.mjs'
import { linkedIssues } from './triage.mjs'

const TRIES = 3

/**
 * Records the pull request of a `closed` event with `api`, github(token), or, with `dryRun`, only
 * says what it would record. Resolves to what to report: { notes, warnings, errors }. An issue
 * that fails is an error, and the others are still recorded.
 */
export async function recordMerge(event, { api, dryRun = false }) {
  const report = { notes: [], warnings: [], errors: [] }
  const pr = event.pull_request
  const issues = linkedIssues(pr.title)
  const branch = event.repository.default_branch
  if (!pr.merged || pr.base.ref !== branch || !issues.length) {
    report.notes.push(`#${pr.number} isn't an issue's pull request merged into ${branch}`)
    return report
  }
  const stated = statedParts(pr.body ?? '')
  const closed = closedIssues(pr.body ?? '')
  const repo = event.repository.full_name
  const shared = { api, repo, pr: pr.number, dryRun, report }
  for (const issue of issues) {
    await recordIn({ ...shared, issue, stated: stated.get(issue) })
    const parent = await parentOf({ ...shared, issue })
    // The description says whether more is to come: the issue may not have closed yet.
    const soFar = !closed.includes(issue)
    if (parent) await recordIn({ ...shared, issue: parent, subIssue: issue, soFar })
  }
  return report
}

// The number of an issue's parent in the same repository, or null.
async function parentOf({ api, repo, issue, pr, report }) {
  try {
    const parent = await api('GET', `/repos/${repo}/issues/${issue}/parent`)
    const home = parent.repository_url.split('/repos/')[1]
    if (home.toLowerCase() === repo.toLowerCase()) return parent.number
    const where = `${home}#${parent.number}, in another repository`
    report.notes.push(`#${issue}'s parent is ${where}, so #${pr} isn't recorded there`)
  } catch (error) {
    if (error.status === 404) return null // it has no parent
    report.errors.push(
      `couldn't look up #${issue}'s parent: ${oneLine(error)}. If it has one, add #${pr} to ` +
        `#${issue}'s row there by hand`,
    )
  }
  return null
}

const oneLine = (error) => error.message.replace(/\s+/g, ' ')

// GitHub has no conditional write for an issue's body, so each try reads it right before writing,
// and the next one's read shows whether the number is there. Only the cell is compared, so an edit
// someone makes elsewhere in the body is kept. With `subIssue`, `issue` is its parent.
async function recordIn(options) {
  const { api, repo, issue, subIssue, pr, stated = [], soFar, dryRun, report } = options
  const path = `/repos/${repo}/issues/${issue}`
  let where = subIssue
    ? `#${subIssue}'s row of #${issue}`
    : place(issue, stated.length === 1 ? stated[0] : '')
  let warnsOfColumn = false
  let unread = false // whether a write went through that hasn't been read back
  try {
    for (let writes = 0; ; writes++) {
      const body = (await api('GET', path)).body ?? ''
      unread = false
      const table = planTable(body)
      if (!table?.rows.length && !writes) {
        report.notes.push(`#${issue} has no delivery plan, so there's nothing to record`)
        return
      }
      if (!table?.rows.length) throw new Error('its delivery plan was removed')
      const row = subIssue ? subIssueRow(table, subIssue) : partRow(table, stated, issue)
      if (row === -1 && !writes) {
        report.notes.push(`#${issue}'s delivery plan has no row for #${subIssue}`)
        return
      }
      if (row === -1) throw new Error('its row was removed')
      if (!subIssue) where = place(issue, table.rows[row][table.columns.part]?.text)
      const next = addMergedPr(body, row, pr, { soFar })
      if (next === body) {
        report.notes.push(writes ? `added #${pr} to ${where}` : `#${pr} is already in ${where}`)
        break
      }
      // A sub-issue's row can miss its own earlier pull requests, so one row is enough to warn.
      warnsOfColumn ||= table.columns.merged === -1 && (subIssue || table.rows.length > 1)
      if (dryRun) {
        report.notes.push(`would add #${pr} to ${where}: ${rowText(next, row)}`)
        break
      }
      if (writes === TRIES) throw new Error("the change didn't stick after three tries")
      await api('PATCH', path, { body: next })
      unread = true
    }
  } catch (error) {
    const [did, todo] = unread
      ? ['confirm', 'Check it there']
      : ['record', 'Add it to its row by hand']
    report.errors.push(`couldn't ${did} #${pr} in ${where}: ${oneLine(error)}. ${todo}`)
  }
  if (warnsOfColumn) {
    report.warnings.push(
      `adding #${pr} to #${issue}'s delivery plan also adds a Merged PR column, ` +
        'without the pull requests that merged earlier: fill them in by hand',
    )
  }
}

const place = (issue, part) =>
  part ? `part ${part}'s row of #${issue}` : `#${issue}'s delivery plan`

function rowText(body, row) {
  const { start } = planTable(body).rows[row][0]
  return body
    .slice(body.lastIndexOf('\n', start) + 1)
    .split(/\r?\n/, 1)[0]
    .trim()
}

async function main() {
  const index = process.argv.indexOf('--event')
  const eventPath = index === -1 ? process.env.GITHUB_EVENT_PATH : process.argv[index + 1]
  if (!eventPath) {
    console.error('Usage: node scripts/dev-process/record-merge.mjs [--event <file>] [--dry-run]')
    process.exit(2)
  }
  const event = JSON.parse(readFileSync(eventPath, 'utf8'))
  if (!event.pull_request || !event.repository) {
    console.error("record-merge: the event isn't a pull request's")
    process.exit(2)
  }
  const dryRun = process.argv.includes('--dry-run')
  // Only a dry run falls back to gh's login, so running this by hand can't write by accident.
  const token = dryRun ? localCredentials().token : process.env.GITHUB_TOKEN
  if (!token) {
    console.error('record-merge: GITHUB_TOKEN is not set')
    process.exit(2)
  }
  const { notes, warnings, errors } = await recordMerge(event, { api: github(token), dryRun })
  const inActions = process.env.GITHUB_ACTIONS === 'true'
  const say = (level, text) =>
    console.log(inActions ? `::${level} title=Delivery plan::${text}` : `${level}: ${text}`)
  for (const note of notes) console.log(`record-merge: ${note}`)
  for (const warning of warnings) say('warning', warning)
  for (const error of errors) say('error', error)
  // exitCode, not exit(): exiting while fetch still holds a connection crashes Node on Windows.
  if (errors.length) process.exitCode = 1
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(`record-merge: ${error.message}`)
    process.exitCode = 1
  })
}
