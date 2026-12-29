# Finance Stack

A containerized personal finance data warehouse for aggregating, storing, and visualizing
multi-account financial data: PostgreSQL 18, a Next.js 16 app, a Python importer, and optional
Metabase, GlitchTip, and Caddy services, run with Docker Compose. Solo-developer project, built
with the shared dev process (Dev process, below).

## Commands

- `make up`: the whole stack (README, "Getting started"). `COMPOSE_PROFILES` in `.env` adds the
  optional services. It and `make down` refuse when another folder started the stack, such as an
  installed release. Without `make`, run `scripts/check-compose-owner.sh` before
  `docker compose up -d --build` or `down`. `make` lists the other targets.
- `make db-reset`: drops and rebuilds `Finances_Test`, and only it, beside any stack. It loses its
  users and what tests or a `dev:verify` walk-through wrote. Stop `next dev` first: an open
  connection refuses the drop, but an idle server has none.
- In `app/`: `npm run dev`, `npm run dev:verify` (port 3003, beside the stack), `npm run lint`,
  `npm run typecheck`, `npm test` (Vitest), and `npm run test:e2e` (Playwright); the gates
  `npm run check:changelog`, `npm run check:docs`, `npm run check:seed-references`, and
  `npm run check:audit`; and `npm run db:generate -- --name <description>` for a migration
  (docs/schema-changes.md).
- In `importer/`: `pytest tests -v`.
- `git commit` runs `.githooks/pre-commit` (CONTRIBUTING.md, "Pre-commit hook"), once `npm install` in
  `app/` has turned it on. It needs gitleaks 8.20.0 or later on the `PATH`, and `app/node_modules` in
  each worktree when code is staged. Fix what it refuses, rather than pass `--no-verify`.

## Where things are

- `app/`: the Next.js app, with Auth.js and Drizzle (`app/drizzle/` holds the migrations).
  `importer/`: file ingestion. `init-db/`: database initialization. `deploy/`: the release
  bundle. `caddy/` and `scripts/`: the edge proxy and the operations scripts.
- docs/README.md indexes the guides. CONTRIBUTING.md has the workflow and every CI gate.

## Conventions

- A shell check that reads an `.env` or `.env.example` value reads it as Compose does, through
  `env_file_read` in `deploy/deploy.sh`: load its functions, don't copy them (#260, #485).
- `deploy.sh` runs on the host's awk, as old as mawk 1.3.3, which has no `[[:space:]]`-style classes:
  spell the characters out (`env_file_read_line`). Check by eye: the test's awks take them (PR #507).
- A Dockerfile layer that takes a fixed package over the base asserts the version with `>` or `=`,
  never `<`: `apk version -t` prints nothing for what it can't read (`app/Dockerfile`, PR #520).
- Run `shellcheck` on a changed script before pushing (the `koalaman/shellcheck:stable` image
  works): the verify command doesn't, and CI covers only `backup-smoke.yml`'s list.
- Every balance rebuild runs the definer function `rebuild_account_balance()` (ADR 0010: a
  change to it changes the importer's privileges). Several accounts go through
  `rebuildAccountBalances`, in ascending id order, or a hand-rolled loop can deadlock (#463).
- A read of `account_balance_history` for open accounts filters on `closed_date`, end date or not:
  saving one rebuilds no balances, so rows can run past it (`getDebtPositions()`; not all do, #643).
- Interest and weighted rates are summed in whole cents and thousandths of a percent, then rounded
  once, and a worked-out rate is shown through `Intl.NumberFormat`: a float product or `toFixed(2)`
  can round an exact half down (`summarizeDebtCost()` and `formatAprRate()`, PR #640, PR #647).
- A guard against deleting a parent with `ON DELETE CASCADE` children runs in the delete's
  transaction, after `FOR UPDATE` on the parent. Saving or deleting a child locks the parent `FOR
  NO KEY UPDATE` (`FOR UPDATE` blocks every other child's FK write), or an edit that waits on a
  delete updates nothing and reports success (`categories.ts`, `lib/actions/budget.ts`, #542).
- A guard reads what its lock protects from the locked row, and other rows in a statement after the
  lock, or it misses what committed during the wait; an account is locked before its type
  (`checkRatesAndLimits()`, #607). A race test runs both orders (`whileHeld()`, docs/testing.md).
- The audit trigger logs no-op `UPDATE`s: a save that may be one compares in SQL (`IS NOT DISTINCT
  FROM`, as `numeric`, so `600` equals `600.00`) and returns first (`runChange()` in `budget.ts`).
- "Today" for anything a save counts from is Postgres's `CURRENT_DATE`, never the browser's, read
  once per page and passed down, or two reads can straddle midnight UTC (PR #634). A client that
  notices the day turning uses the instant it ends (`todayAsOf()`, #135). A month's first day is
  `date_trunc('month', CURRENT_DATE::timestamp)::date`: a bare `date` uses the session TimeZone. An
  `sql` helper casts `(${date})::date`, or `… - 1` binds to the cast (`capsInForceOn()`, #545).
- An edit form for a row a background job also writes posts the value it loaded, so a form left
  open isn't read as an edit (`loadedNextRunDate` in `app/lib/actions/recurring-transaction.ts`).
- Every field in a form with an `action` is state: React resets uncontrolled ones when the action
  ends, refused or not, and the next save posts the old value. A text field the server renders
  takes `useTextInput()`, since React never hears of text typed before it hydrates, and carries the
  `name` itself, since a hidden copy posts empty before then (#625). The form's first render reads
  no browser date or time zone: a mismatch rebuilds it and loses that text (#662). A native
  `<select>` or checkbox can show its reset value even as state (`account-form.tsx`, #614, #623).
- A typed dollar amount is read only by `readAmount()`, and what it can't read in full posts as
  typed, for the action to refuse: stripping characters or `parseFloat` saves another number (`10k`
  as 10.00, #624). Where empty means "not set", a typo posted as empty clears the value:
  `type="number"` reads it as `""`, and stripping empties a stray `$` (`postedLimit`, PR #621).
- Whether the user typed in a field is its own state, set from `onInput`: comparing with the prefill
  misses a value typed back, and pasting the same text fires no `onChange` (`markTyped`, PR #628).
- Account pickers list open accounts only, but an edit form keeps the row's own closed account, or
  a save silently clears the link (`accountOptions` in `recurring-transaction-dialog.tsx`).
- A UI preference in the first paint is a cookie the server parses defensively (`sidebar-state.ts`),
  or the page shifts; any other is localStorage (`date-range-macros.ts`, #118).
- Content moved off-screen, not unmounted, is `inert`, or Tab reaches it (`ui/sidebar.tsx`, #118).
- What hovering a row reveals also shows on `has-focus-visible:` (not `focus-within:`, which stays on
  after a mouse cancels its dialog) and, for touch, `hover-none:` (`entity-card.tsx`, #525).
- A control whose success removes or replaces it sends focus to one that stays, or it falls to
  `<body>`: a row's delete through `focusAfterDelete` (`delete-entity-dialog.tsx`; its other callers
  don't pass it yet, #553), and a pager's link through a module-level press record, since the next
  state may mount a fresh nav, only once the pressed control is gone (`budget-month-nav.tsx`, #566).
- A refused save revalidates the page (`runChange()`), which can remove the opener under its open
  dialog, so a row dialog's `finalFocus` returns the opener itself while it `isConnected`, else one
  that stays (`focusOnClose`, PR #572). Base UI's default misses it after a Safari mouse click
  (#631). A refusal that would make the page a 404 doesn't (`saveLiabilityTerms`).
- A dialog reads what its save depends on (create or update, the month) when it opens: a refusal's
  revalidation can turn the month in its live props (`saveTarget` in `budget-total-card.tsx`, #572).
- A `next/link` styled as a button is a client component calling `cn(buttonVariants(…))`: a server
  component can't call `button.tsx`, `<Button render={<Link/>}>` is `role="button"`, a `<Button>` in
  a `<Link>` is two Tab stops, and bare `buttonVariants()` loses its light-theme outline (PR #566).
- A control that changes the search params builds the address on `useLatestAddress()`'s `latest`, in
  the page's `LatestAddressProvider`, and loads it with `go()` (a link, from `onNavigate`):
  `useSearchParams()` alone drops another control's change that's loading (`latest-address.tsx`, PR
  #681; not all do, #683). `scroll: false` keeps a phone from jumping to the top.
- Recharts hides a bar's label while it animates, which it does again for each new `data` array, so
  for each server render: keep the old array while its values are equal. A line in the plot goes in
  a `ZIndexLayer` above the tooltip's highlight. A minimum height with an aspect ratio is also a
  minimum width: wrap it in `w-0 min-w-full` (`budget-history-chart.tsx`, #560).
- A `<ul>` gets `role="list"`, or VoiceOver in Safari drops the list (`budget-progress-card.tsx`).
- Text newly made `truncate` gets `px-0.5`, or `overflow: hidden` clips an antialiased pixel off
  its first or last letter, which only a pixel comparison shows (`GaugeBadge`'s title, PR #558).
- A page's columns follow the room it has (`@container`, `@3xl:`), not the window: an open sidebar
  takes 16rem. A row wraps, or `truncate` can cut its name to nothing (`accounts-by-category.tsx`).
- A theme token in an SVG attribute is `var(--token)`: `hsl(var(--token))` draws black or nothing
  (#556). A new color token gets a contrast test in both themes (`utilization-bands.test.ts`).
- An integration test that reads `audit_log` filters on a `maxAuditId()` watermark taken before
  the action; `row_pk` alone matches stale rows once ids are reused (`audit-watermark.ts`, PR #486).
- A transaction read that needs no joined name reads `transactions`, not `v_transactions_full`,
  through the one `buildWhereClause(filters, source)`. It matches the view only while every inner
  join there follows a `NOT NULL` foreign key (`queries/transactions.test.ts` checks, Issue #146).
- `Finances_Test` keeps what a `dev:verify` walk-through writes. A suite for a table nothing seeds
  empties it in `beforeEach`, before any `maxAuditId()` watermark (`actions/budget.test.ts`, #571).
  One that sums the whole database also deletes a killed run's rows (`clearLeftovers()`, PR #573).
  One that compares whole tables needs `next dev` stopped, or `RECURRING_SCHEDULER=off`, and no
  Playwright run. One that creates accounts deletes them with `deleteTestAccounts()` (#539).
- Browsers don't scope cookies by port: signing in to `dev:verify` on 3003 signs that browser out of
  3001. Check in a private window or Playwright, never the user's own browser (#501), and at
  `localhost`: `127.0.0.1` never hydrates. A full-page screenshot fakes `width(0)` warnings (#128).
- An E2E check of the first paint reads the server HTML (`page.request.get`): `toHaveAttribute`
  retries for 10s, and `next start` reports no hydration mismatch. A click or key before hydration
  does nothing, so retry it in `toPass()`, acting only while the state isn't yet the target
  (`app/e2e/sidebar-state.spec.ts`). List a new spec in docs/testing.md, "The exceptions".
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
| Run the app       | `make up`, or `RECURRING_SCHEDULER=off npm run dev:verify` in `app/` beside it (port 3003; `npm run dev` on 3001 once `finance-app` is stopped; README)                                                                                                                                 |
| Format            | n/a: ESLint (`npm run lint` in `app/`) is the style gate; there's no formatter                                                                                                                                                                                                          |
| Next version      | `node scripts/dev-process/release.mjs next` in the root (docs/releases.md, "Choosing the bump")                                                                                                                                                                                         |
| Prepare a release | `node scripts/dev-process/release.mjs prepare` in the root, then the `**Migration:**` marker under the new heading and `npm version X.Y.Z --no-git-tag-version` in `app/`; `npm run check:changelog` holds them together (docs/releases.md)                                             |
| User guide        | docs/using-the-app.md for using the app, a topic per task (walk a new or changed topic through in the running app); README.md and the guides docs/README.md indexes for installing and running it                                                                                       |
| Roadmap           | GitHub milestones named `Phase N — <theme>`, with the Projects board (https://github.com/aellington89/finance-stack/projects); a feature is `<N>.<n> · <name>` in its phase                                                                                                             |
| GitHub project    | https://github.com/users/aellington89/projects/24 ("Iterative Development - Finances Stack"; docs/PROCESS.md has its Priority and Size scales)                                                                                                                                          |
