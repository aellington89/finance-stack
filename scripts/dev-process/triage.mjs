#!/usr/bin/env node
// Gives a new issue or pull request what https://github.com/aellington89/dev_process/blob/main/standards/labels.md
// says it opens with, when whoever opened it didn't set it:
//   - the repository's owner as its assignee;
//   - labels from its title (for a pull request, its kind; an Issue PR copies the labels of every
//     issue its title names, except the stage labels);
//   - for a pull request someone else opened, such as Dependabot's, a review request for the
//     owner, which puts it in the owner's pull requests Inbox.
// Anything already set is left alone. Putting a new issue on the repository's GitHub project is
// the GitHub project's own Auto-add workflow's job: a workflow's GITHUB_TOKEN can't reach projects.
//
// It also keeps an open issue's status where its stage label puts it (the labels standard's
// "Stage and status"): when the issue opens, and on every later event of the issue's, where it
// only sets the status. It leaves a closed issue's status alone, since closing sets it.
//
// In CI, it reads the issues or pull_request event ($GITHUB_EVENT_PATH) and calls the GitHub API
// with $GITHUB_TOKEN:
//   node scripts/dev-process/triage.mjs
// To see what it would do with an event, without calling the API:
//   node scripts/dev-process/triage.mjs --event <file> --dry-run

import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { github } from './github.mjs'

const ISSUE_LABELS = [
  [/^Spike: \S/, ['type: spike', 'stage: research']],
  [/^Upgrade: \S/, ['type: upgrade']],
  [/^Chore: \S/, ['type: chore']],
]
const PR_LABELS = [
  [/^Upgrade: \S/, ['type: upgrade']],
  [/^Release: \S/, ['type: release']],
  [/^Docs: \S/, ['documentation']],
  [/^Chore: \S/, ['type: chore']],
]
const ISSUE_PR = /^Issue (#\d+(?:, #\d+)*) - \S/
const STAGE_STATUS = {
  'stage: research': 'Todo',
  'stage: design': 'Todo',
  'stage: ready': 'Todo',
  'stage: in progress': 'In progress',
  'stage: review': 'In review',
}

/**
 * The issues an Issue pull request's title names, in order: `Issue #12 - Tag Filter` (or one of
 * its parts) names 12, and a bundle, `Issue #14, #15 - …`, names 14 and 15. Empty for any other
 * title.
 */
export function linkedIssues(title) {
  const match = title.trim().match(ISSUE_PR)
  return match ? [...match[1].matchAll(/#(\d+)/g)].map((m) => Number(m[1])) : []
}

/** The labels an issue or pull request opens with, from its title. */
export function labelsFor({ pullRequest, title, issueLabels = [] }) {
  const text = title.trim()
  if (pullRequest && ISSUE_PR.test(text)) {
    return [...new Set(issueLabels)].filter((name) => !name.startsWith('stage: '))
  }
  const rules = pullRequest ? PR_LABELS : ISSUE_LABELS
  return rules.find(([pattern]) => pattern.test(text))?.[1] ?? []
}

/**
 * The status an issue's stage label puts it at: Backlog with no stage label, otherwise the one
 * the labels standard maps it to. Null for a closed issue, whose close reason sets its status,
 * and for one with more than one stage label, or a stage the mapping doesn't know.
 */
export function statusFor({ state, labels }) {
  if (state === 'closed') return null
  const stages = labels.filter((name) => name.startsWith('stage: '))
  if (stages.length === 0) return 'Backlog'
  return stages.length === 1 ? (STAGE_STATUS[stages[0]] ?? null) : null
}

const sameStatus = (status, name) => status?.name?.toLowerCase() === name.toLowerCase()

/**
 * What to change on an issue or pull request:
 * { assignee, labels, reviewer, status, notes }, where assignee and reviewer are a login or null,
 * and status is the name to set, or null.
 * `current` is its state now ({ state, status, assignees, labels }, as names), which may be newer
 * than the event. A `status` key that's missing means statuses aren't available; null means it
 * has none yet.
 * `issueLabels` are the labels of the issues an Issue pull request names, together.
 * Only an `opened` event assigns and labels; any other event of an issue only sets its status.
 */
export function plan(event, current, issueLabels = []) {
  const pullRequest = Boolean(event.pull_request)
  const item = event.pull_request ?? event.issue
  const owner = event.repository.owner
  const opened = event.action === 'opened'
  const notes = []
  const personal = owner.type !== 'Organization'
  if (opened && !personal) notes.push(`${owner.login} is an organization, so no one is assigned`)

  const assignee = opened && personal && current.assignees.length === 0 ? owner.login : null
  const titleLabels = labelsFor({ pullRequest, title: item.title, issueLabels })
  const labels = opened && !current.labels.length ? titleLabels : []
  if (opened && !current.labels.length && !labels.length) {
    notes.push(`no labels from its title, so ${pullRequest ? 'add them' : '/triage adds them'}`)
  }
  const author = item.user?.login
  const reviewer = pullRequest && personal && author !== owner.login ? owner.login : null

  let status = null
  if (!pullRequest) {
    // With no labels at all, map from what the opened run adds, so a run that reads the issue
    // before that one labels it doesn't set a status nothing would correct.
    const mapped = statusFor({
      state: current.state,
      labels: current.labels.length ? current.labels : titleLabels,
    })
    if (!('status' in current)) notes.push("issue statuses aren't available here, so none is set")
    else if (current.state === 'closed') notes.push('it is closed, so its status is left alone')
    else if (!mapped) notes.push("its stage labels don't map to one status, so its status waits")
    // Assigning moves an issue to Todo, so a run that assigns sends its status too, even one it
    // already has.
    else if (assignee || !sameStatus(current.status, mapped)) status = mapped
  }
  return { assignee, labels, reviewer, status, notes }
}

/**
 * Sends `body` (a status, assignees, or both) to an issue. When the API rejects the status name
 * (422), as in a repository with statuses of its own, it sends the rest without it and returns a
 * note instead of failing. Any other error fails, as does a 422 to a body with no status.
 */
export async function setStatus(api, issuePath, body) {
  try {
    await api('PATCH', issuePath, body)
    return null
  } catch (error) {
    if (error.status !== 422 || !('status' in body)) throw error
    const { status, ...rest } = body
    if (Object.keys(rest).length) await api('PATCH', issuePath, rest)
    return `status ${status} isn't one of this repository's statuses, so none is set`
  }
}

/**
 * Applies the plan for `event` with `api`, or, with `dryRun`, only says what it would do. An
 * opened issue is labeled first, then assigned and given its status in one call, so GitHub's own
 * move to Todo on assignment has no separate assignment to follow; it's read back once in case
 * that move landed anyway.
 */
export async function triage(event, { api, current, issueLabels = [], dryRun = false, log }) {
  const item = event.pull_request ?? event.issue
  const kind = event.pull_request ? 'pull request' : 'issue'
  const repo = event.repository.full_name
  const issuePath = `/repos/${repo}/issues/${item.number}`
  const { assignee, labels, reviewer, status, notes } = plan(event, current, issueLabels)
  const say = (summary) =>
    log(`triage: ${dryRun ? 'would ' : ''}${summary} on ${kind} #${item.number}`)
  let acted = false

  if (labels.length) {
    if (!dryRun) await api('POST', `${issuePath}/labels`, { labels })
    say(`label ${labels.join(', ')}`)
    acted = true
  }
  if (assignee && event.pull_request) {
    if (!dryRun) await api('POST', `${issuePath}/assignees`, { assignees: [assignee] })
    say(`assign ${assignee}`)
    acted = true
  } else if (assignee || status) {
    const body = { ...(assignee ? { assignees: [assignee] } : {}), ...(status ? { status } : {}) }
    const note = dryRun ? null : await setStatus(api, issuePath, body)
    if (assignee) say(`assign ${assignee}`)
    if (note) notes.push(note)
    else if (status) say(`set status ${status}`)
    acted = true
    if (status && !note && !dryRun && event.action === 'opened') {
      const after = (await api('GET', issuePath)).status
      if (!sameStatus(after, status)) {
        const again = await setStatus(api, issuePath, { status })
        log(`triage: GitHub moved it to ${after?.name ?? 'no status'}, so set ${status} again`)
        if (again) notes.push(again)
      }
    }
  }
  if (reviewer) {
    const path = `/repos/${repo}/pulls/${item.number}/requested_reviewers`
    if (!dryRun) await api('POST', path, { reviewers: [reviewer] })
    say(`request a review from ${reviewer}`)
    acted = true
  }
  for (const note of notes) log(`triage: ${note}`)
  if (!acted) log(`triage: ${kind} #${item.number} already has what it needs`)
}

function option(name) {
  const index = process.argv.indexOf(`--${name}`)
  return index === -1 ? undefined : process.argv[index + 1]
}

const names = (list = []) => list.map((entry) => entry.login ?? entry.name)

/** An issue's state as plan() reads it; `status` is left out where the API has none. */
function stateOf(issue) {
  const state = {
    state: issue.state,
    assignees: names(issue.assignees),
    labels: names(issue.labels),
  }
  return 'status' in issue ? { ...state, status: issue.status } : state
}

async function main() {
  const eventPath = option('event') ?? process.env.GITHUB_EVENT_PATH
  if (!eventPath) {
    console.error('Usage: node scripts/dev-process/triage.mjs [--event <file>] [--dry-run]')
    process.exit(2)
  }
  const event = JSON.parse(readFileSync(eventPath, 'utf8'))
  const item = event.pull_request ?? event.issue
  if (!item || !event.repository) {
    console.error('triage: the event is neither an issue nor a pull request')
    process.exit(2)
  }
  const dryRun = process.argv.includes('--dry-run')
  const repo = event.repository.full_name
  const linked = event.pull_request ? linkedIssues(item.title) : []

  let current = stateOf(item)
  let issueLabels = []
  let api
  if (!dryRun) {
    const token = process.env.GITHUB_TOKEN
    if (!token) {
      console.error('triage: GITHUB_TOKEN is not set')
      process.exit(2)
    }
    api = github(token)
    current = stateOf(await api('GET', `/repos/${repo}/issues/${item.number}`))
    for (const number of linked) {
      try {
        issueLabels.push(...names((await api('GET', `/repos/${repo}/issues/${number}`)).labels))
      } catch (error) {
        if (error.status !== 404) throw error
      }
    }
  }
  await triage(event, { api, current, issueLabels, dryRun, log: console.log })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(`triage: ${error.message}`)
    process.exit(1)
  })
}
