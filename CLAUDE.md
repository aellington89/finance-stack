# Finance Stack

A containerized personal finance data warehouse for aggregating, storing, and visualizing
multi-account financial data: PostgreSQL 18, a Next.js 16 app, a Python importer, and optional
Metabase, GlitchTip, and Caddy services, run with Docker Compose. Solo-developer project, built
with the shared dev process (Dev process, below).

## Commands

- `docker compose up`: the whole stack (README, "Getting started"). `COMPOSE_PROFILES` in
  `.env` adds the optional services.
- In `app/`: `npm run dev`, `npm run dev:verify` (port 3003, beside the stack), `npm run lint`,
  `npm run typecheck`, `npm test` (Vitest), and `npm run test:e2e` (Playwright); the gates
  `npm run check:changelog`, `npm run check:docs`, `npm run check:seed-references`, and
  `npm run check:audit`; and `npm run db:generate -- --name <description>` for a migration
  (docs/schema-changes.md).
- In `importer/`: `pytest tests -v`.

## Where things are

- `app/`: the Next.js app, with Auth.js and Drizzle (`app/drizzle/` holds the migrations).
  `importer/`: file ingestion. `init-db/`: database initialization. `deploy/`: the release
  bundle. `caddy/` and `scripts/`: the edge proxy and the operations scripts.
- docs/README.md indexes the guides. CONTRIBUTING.md has the workflow and every CI gate.

## Conventions

- A shell check that reads an `.env` or `.env.example` value reads it as Compose does, by the
  rules in the comment above `env_file_read` in `deploy/deploy.sh` (checked against Compose by
  `scripts/test-env-file-get.sh`, Issue #485). Load its functions, don't copy them (Issue #260).
- `deploy.sh` runs on the host's awk, as old as mawk 1.3.3 (Debian 10), which has no
  `[[:space:]]`-style classes: spell the characters out (`env_file_read_line` in `deploy/deploy.sh`). The test's
  gawk and mawk 1.3.4 both accept classes, so only review catches this (PR #507).
- A Dockerfile layer that takes a fixed package over the base asserts the version it got, with
  a positive comparison (`>` or `=`, never against `<`): `apk version -t` prints nothing for a
  string it can't read (`app/Dockerfile`'s migrate stage, PR #520; `scripts/Dockerfile`).
- The verify command lints no shell: run `shellcheck` on a changed script before pushing (the
  `koalaman/shellcheck:stable` image works). CI runs it only over `backup-smoke.yml`'s list.
- Every balance rebuild runs the definer function `rebuild_account_balance()` (ADR 0010: a
  change to it changes the importer's privileges). Several accounts go through
  `rebuildAccountBalances`, in ascending id order, or a hand-rolled loop can deadlock (Issue
  #463). The function's `SET lock_timeout` beats a caller's, so a test shortens it with `ALTER
  FUNCTION` in a transaction it rolls back. psycopg2 raises its 55P03 as an `OperationalError`,
  so `poll.py` checks `LockNotAvailable` before `is_connection_error` (Issue #394).
- A guard against deleting a parent with `ON DELETE CASCADE` children runs inside the delete's
  transaction, after `FOR UPDATE` on the parent; a save of a child locks the parent `FOR NO KEY
  UPDATE`, since `FOR UPDATE` blocks the `FOR KEY SHARE` every other child's FK write takes
  (`categories.ts` and `lib/actions/budget.ts`, Issue #542). Deleting one child takes the save's
  lock too, or an edit that waits on it updates nothing and reports success.
- A guard reads what its lock protects from the locked row, and other rows in a statement after the
  lock, or it misses what committed during the wait; an account is locked before its type
  (`checkRatesAndLimits()`, Issue #607). A race test runs both orders (`whileHeld()`), committing
  only after `waitForBlockedSessions()` sees the other side waiting (docs/testing.md).
- The audit trigger logs an `UPDATE` that changes nothing: a save that may be a no-op compares in
  SQL (`IS NOT DISTINCT FROM`, cast to `numeric`, so `600` equals `600.00`) and returns before
  writing (`runChange()` in `lib/actions/budget.ts`).
- "Today" for anything a save counts from is Postgres's `CURRENT_DATE`, read by the page, never
  the browser's date; a client that must notice the day turning uses the instant it ends
  (`getRecurringToday()` and `todayAsOf()`, Issue #135). A month's first day is
  `date_trunc('month', CURRENT_DATE::timestamp)::date`: on a bare `date` it takes the
  `timestamptz` overload and the session TimeZone. An `sql` helper casts an interpolated
  fragment as `(${date})::date`, or `… - 1` binds to the cast (`capsInForceOn()`, PR #545).
  A page that shows one query's figures under a label from another's day reads the day once
  and passes it on: two `CURRENT_DATE`s in one `Promise.all` can fall either side of midnight
  UTC (`getBudgetProgress(month)` in `dashboard/accounting/budget/page.tsx`, PR #558).
- An edit form for a row a background job also writes posts the value it loaded, so a form left
  open isn't read as an edit (`loadedNextRunDate` in `app/lib/actions/recurring-transaction.ts`).
- Every field in a form with an `action` is state: React resets uncontrolled ones when the action
  ends, refused or not, and the next save posts the old value. A text field the server renders
  takes `useTextInput()`, since React never hears of text typed before it hydrates. A native
  `<select>` or checkbox can show its reset value even as state (`account-form.tsx`, #614, #623).
- Account pickers list open accounts only. An edit form keeps the row's own closed account
  (`accountOptions` in `recurring-transaction-dialog.tsx`, `initialAccountValue` in
  `transaction-edit-row.tsx`); blanking it makes a save silently clear the link.
- ESLint's `react-hooks/purity` (React Compiler) rejects `Date.now()` in a function defined
  during render, even one only a click handler calls: read the clock in a helper it calls.
- A UI preference that changes the first paint's layout is a cookie the server component reads
  and parses defensively (`sidebar_state` through `components/ui/sidebar-state.ts`,
  `txn-visible-columns`); one that shows only after an interaction is localStorage
  (`date-range-macros.ts`). Read on the client, a cookie paints wrong and then shifts (#106, #118).
- Content moved off-screen rather than unmounted is `inert`, or Tab reaches it ahead of the
  page (the collapsed `sidebar-container` in `components/ui/sidebar.tsx`, #118).
- A control whose success removes or replaces it sends focus to one that stays, or it falls to
  `<body>`: a dialog's row action through `finalFocus` (`stop-budget-dialog.tsx`, PR #547; the
  Recurring tab's delete still drops it), and a pager's link that lands on its bound or on **This
  month** through a module-level press record, since the next state may mount a fresh nav; it
  acts only when the pressed control is gone, as Safari's mouse click doesn't focus a link
  (`budget-month-nav.tsx`, PR #566). A refused save revalidates the page too (`runChange()`),
  which can remove the opener under its open dialog, so a row dialog's `finalFocus` is a function:
  the opener while it `isConnected`, else one that stays (PR #572; `focusOnClose` in
  `rates-and-limits-card.tsx`, #608; the Budget tab's returns Base UI's default, what had focus
  before, which isn't the opener after a Safari mouse click, #631). A refusal that would turn the
  page into a 404, message and all, doesn't (`saveLiabilityTerms`).
- A dialog reads what its save depends on (create or update, the month) when it opens, not from
  live props: the revalidation after a refusal can turn the month under it, and a second press
  saves into the next one (`saveTarget` and `stopMonth` in `budget-total-card.tsx`, PR #572).
- A `next/link` styled as a button is a client component calling `cn(buttonVariants(…))`: a
  server component can't call the `"use client"` `button.tsx`, `<Button render={<Link/>}>` makes
  it `role="button"`, and bare `buttonVariants()` lets `border-transparent` hide the outline in
  the light theme. A link that changes only the search params takes `scroll={false}`, or each
  click scrolls a phone back to the top (`budget-month-nav.tsx`, PR #566).
- A `<ul>` gets `role="list"`, or VoiceOver in Safari drops the list (`budget-progress-card.tsx`).
- Text newly made `truncate` gets `px-0.5`, or `overflow: hidden` clips an antialiased pixel off
  its first or last letter, which only a pixel comparison shows (`GaugeBadge`'s title, PR #558).
- An integration test that reads `audit_log` filters on a `maxAuditId()` watermark taken before
  the action; `row_pk` alone matches stale rows once ids are reused (`audit-watermark.ts`, PR #486).
- A transaction read that needs no joined name reads `transactions`, not `v_transactions_full`,
  through the one `buildWhereClause(filters, source)`. It matches the view only while every inner
  join there follows a `NOT NULL` foreign key (`queries/transactions.test.ts` checks, Issue #146).
- `Finances_Test` keeps what a `dev:verify` walk-through writes. A suite for a table nothing seeds
  empties it in `beforeEach`, ahead of any `maxAuditId()` watermark, rather than assuming it
  empty (`budget_totals` in `actions/budget.test.ts`, PR #571). One that sums the whole database
  (every category's spending) also deletes, by description and date, the rows a killed run left:
  `afterEach` doesn't run then (`clearLeftovers()` in `queries/budgets.test.ts`, PR #573). One that
  compares whole tables needs any `next dev` on it stopped, or run with `RECURRING_SCHEDULER=off`.
- Browsers don't scope cookies by port, so signing in to `dev:verify` on 3003 signs that browser
  out of 3001 (`finance-app`). Check in a private window or a Playwright context, never the user's
  own signed-in browser (Issue #501), and at `localhost`: at `127.0.0.1` Next dev blocks
  `/_next/hmr`, so the page never hydrates. A full-page screenshot resizes the viewport, and
  Recharts then logs `width(0) and height(0)` warnings: compare console logs without one (#128).
- An E2E check of the first paint reads the server HTML (`page.request.get`, which sends the
  context's cookies): `toHaveAttribute` retries for 10s, and `next start` reports no hydration
  mismatch. A click or key before hydration does nothing, so retry it in `toPass()`, acting only
  while the state isn't yet the target (`app/e2e/sidebar-state.spec.ts`). A new spec gets an
  entry under docs/testing.md's "The exceptions".
- Change `app/package-lock.json` with CI's npm, `npx -y npm@11 install` or `uninstall` in `app/`:
  npm 10 strips the `@next/swc-linux-*` `libc` fields and re-adds a nested `typescript` (#128).
- About 30 tracked files are CRLF (`git ls-files --eol`), such as `app/app/(app)/layout.tsx`: use
  the Edit tool, or a script that keeps `\r\n`, or the whole file becomes the diff (#118).

## Dev process

@~/.claude/dev_process/CONVENTIONS.md

This project follows the shared development process in `~/.claude/dev_process` (from
`aellington89/dev_process`; the version of its synced files is in `.dev-process.json`). Its
additions, and where it differs from the shared process, are in `docs/PROCESS.md`. The skills
read these facts:

| Fact              | Value                                                                                                                                                                                                                                                                                   |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Default branch    | `master`                                                                                                                                                                                                                                                                                |
| Verify            | In `app/`: `npm run lint`, `npm run typecheck`, `npm test`, `npm run check:changelog`, `npm run check:docs`, and `npm run check:seed-references`; in `importer/`: `pytest tests`; in the root: `node scripts/dev-process/check-process.mjs`. CI runs every other gate (CONTRIBUTING.md) |
| Unit tests        | `npm test` in `app/`; `test:unit`, `test:jsdom`, and `test:integration` run one project each                                                                                                                                                                                            |
| End-to-end tests  | `npm run test:e2e` in `app/` (Playwright)                                                                                                                                                                                                                                               |
| Run the app       | `docker compose up`, or `RECURRING_SCHEDULER=off npm run dev:verify` in `app/` beside it (port 3003; `npm run dev` on 3001 once `finance-app` is stopped; README)                                                                                                                       |
| Format            | n/a: ESLint (`npm run lint` in `app/`) is the style gate; there's no formatter                                                                                                                                                                                                          |
| Next version      | `node scripts/dev-process/release.mjs next` in the root (docs/releases.md, "Choosing the bump")                                                                                                                                                                                         |
| Prepare a release | `node scripts/dev-process/release.mjs prepare` in the root, then the `**Migration:**` marker under the new heading and `npm version X.Y.Z --no-git-tag-version` in `app/`; `npm run check:changelog` holds them together (docs/releases.md)                                             |
| User guide        | docs/using-the-app.md for using the app, a topic per task (walk a new or changed topic through in the running app); README.md and the guides docs/README.md indexes for installing and running it                                                                                       |
| Roadmap           | GitHub milestones named `Phase N — <theme>`, with the Projects board (https://github.com/aellington89/finance-stack/projects); a feature is `<N>.<n> · <name>` in its phase                                                                                                             |
| GitHub project    | https://github.com/users/aellington89/projects/24 ("Iterative Development - Finances Stack"; docs/PROCESS.md has its Priority and Size scales)                                                                                                                                          |
