# Testing

Covers running unit, integration and end-to-end tests, the static lookup-table fixtures, and the database role gate.

## Database role gate

CI verifies the least-privilege service roles (Issue #130) on every PR via [`scripts/verify-db-roles.sh`](../scripts/verify-db-roles.sh): it applies the real grant files to `Finances_Test`, asserts the whole grant matrix against the catalog, and then connects as each role to confirm that permitted statements succeed and forbidden ones are refused with `SQLSTATE 42501`. Run it yourself with:

```bash
docker compose run --rm --entrypoint bash migrate /scripts/verify-db-roles.sh Finances
```

**The integration suite still connects as `postgres`, and should stay that way.** It does things `finance_app` is deliberately not allowed to, such as these: [`vitest-setup.ts`](../app/tests/integration/vitest-setup.ts) calls `setval()` on the lookup sequences (needs `UPDATE` on the sequence; the role has only `USAGE`), [`auth/verify-credentials.test.ts`](../app/tests/integration/auth/verify-credentials.test.ts) inserts into `users` (read-only to the app role), [`account-cleanup.ts`](../app/tests/integration/account-cleanup.ts) deletes from `audit_log` (read-only to it too), and [`app/tests/integration/scripts/reset-test-db.test.ts`](../app/tests/integration/scripts/reset-test-db.test.ts) creates and drops a role, and passes the suite's login to `make db-reset`'s script, which refuses one that isn't a superuser. Pointing the suite at `finance_app` would fail for exactly the reasons the grants exist — role coverage belongs in the gate above, not in the suite.

## Static lookup tables in integration tests

The integration test `beforeAll` (in [`app/tests/integration/vitest-setup.ts`](../app/tests/integration/vitest-setup.ts)) upserts the full production row set for `account_type_categories` (6 rows), `transaction_types` (12 rows) and the `transaction_categories` rows tests depend on, before any test runs. This is a drift-correction safety net — the seed files already populate these tables on first launch. No manual seed step is required.

**That hook is a safety net, not a definition — and CI now enforces the difference (Issue #178).** A fixture row belongs in [`init-db/seeds/finances-test-mock-data.sql`](../init-db/seeds/finances-test-mock-data.sql), which is what the `migrate` service actually applies to `Finances_Test`. `npm run check:seed-references` asserts that every `transaction_categories` row the `beforeAll` upserts also exists in that seed with the same name, and that the seed tags at least one category with **every reporting role** the query layer can filter on.

The check is directional: the seed may hold rows the hook does not bother re-converging, but never the reverse. Adding a row *only* to `vitest-setup.ts` fails the gate — which is the point. Four liability categories (ids 7, 8, 75 and 76) were pinned by shipping queries and missing from the seed for four releases, and the suite passed anyway because this hook supplied them at startup; the tests were asserting debt totals over a short set without anyone noticing.

The role-coverage half is that same guarantee re-expressed after Issue #111 replaced the pinned IDs with `transaction_categories.reporting_role`. A role no fixture category carries is a role whose aggregate the suite cannot distinguish from zero, so a test asserting over it proves nothing — exactly the shape of the ids 7/8/75/76 gap. The hook re-converges the roles too, unconditionally rather than guarded on `IS NULL`, because a test that retags or clears a category must not leave the next file asserting over a changed set.

> **The `transaction_categories` `INSERT` blocks must stay `(<id>, '<name>')` tuples**, in both the fixture and the hook. The gate's parser reads nothing else, so a third column makes every row in the block stop matching and the checks pass over an empty set — silently. Roles are applied by separate `UPDATE` statements for that reason, and the gate now fails on a block it cannot read rather than trusting the convention to hold.

At runtime, [`/api/health/seed-data`](../app/app/api/health/seed-data/route.ts) performs the equivalent check live: it verifies every ID referenced from [`app/lib/constants/reference-ids.ts`](../app/lib/constants/reference-ids.ts) still resolves to its canonical seed-row name, and returns 503 with a `drift[]` array if any row is missing or renamed. It requires a session and answers 401 without one. Its sibling [`/api/health`](../app/app/api/health/route.ts) is liveness only — one `SELECT 1` plus the build stamp — and is the endpoint the Docker healthcheck and the release smoke test poll (Issue #191). See the Issue #123 changelog entry for the drift response shape.

The two are covered by [`tests/integration/api/health.test.ts`](../app/tests/integration/api/health.test.ts) and [`tests/integration/api/health-seed-data.test.ts`](../app/tests/integration/api/health-seed-data.test.ts), which share their row-restoring fixture via [`tests/integration/api/seed-rows.ts`](../app/tests/integration/api/seed-rows.ts) — a plain module, not a `*.test.ts`, so the project's include glob does not collect it twice. The liveness suite asserts the split holds in both directions: a drifted seed row must still return 200, and the endpoint must issue exactly one query.

## Running tests

Tests use [Vitest](https://vitest.dev/) and are split into three projects,
divided by what each one *needs* rather than by what it covers — no DOM, a DOM,
a database:

| Project | Collects | Environment | Command | Requires DB? |
|---|---|---|---|---|
| Unit | `tests/unit/**/*.test.ts` | node | `npm run test:unit` | No |
| jsdom | `tests/unit/**/*.test.tsx` | jsdom | `npm run test:jsdom` | No |
| Integration | `tests/integration/**/*.test.ts` | node | `npm run test:integration` | Yes (`Finances_Test`) |

The unit and jsdom projects are split **by file extension, not by directory** —
both collect from `tests/unit/`. That is deliberate: the two globs are disjoint
by construction, so no file can be picked up by two projects, and a component
test lives next to the transform test for the same feature.

The [end-to-end suite](#end-to-end-tests) is Playwright rather than Vitest and
runs separately — `npm run test:e2e`.

> **CI and the images run Node 26, the version the README asks for; a machine
> still on Node 22 ships a different ICU build** (78.2 in Node 22.22, 78.3 in
> Node 24 and 26). That matters for any assertion whose expected value comes
> from `Intl` rather than from our own code. `Intl.NumberFormat` with
> `notation: "compact"` is the one that has actually bitten: below the
> compaction threshold, Node 22 renders `$12.0` where Node 24 and 26 render
> `$12`, so an exact assertion there passes locally and fails in CI. Assert on
> what the function under test owns — the currency, the magnitude, the sign —
> and match loosely where ICU decides the rest. Above the threshold (`$1.2K`,
> `$1.5M`) the output is stable and can be asserted exactly.

**Unit tests** cover Zod validation schemas and pure utility functions. They run with no external dependencies.

**jsdom tests** mount React components and hooks with
[Testing Library](https://testing-library.com/docs/react-testing-library/intro/).
See [The jsdom project](#the-jsdom-project) for what the setup file stubs and
the one teardown rule that will bite you.

**Integration tests** run server actions against `Finances_Test`. Ensure `DATABASE_URL` in `app/.env.local` points to `Finances_Test` before running them. The integration test global setup will throw if it detects a non-test URL.

**Without the stack running**, stand up a throwaway `Finances_Test` the way `ci.yml` does, on a port of its own so it can't collide with the stack's 5433, and pass its URL to the run: `docker run -d --name fs-test -e POSTGRES_PASSWORD=changeme -p 55432:5432 postgres:18.6`; then `init-db/roles/00-create-databases.sql`, `npm run db:migrate`, the three `init-db/seeds/` files, `01-create-roles.sql` and `02-grants.sql`, with the variables `ci.yml` sets; then `DATABASE_URL=postgresql://postgres:changeme@localhost:55432/Finances_Test npm test`. Remove it with `docker rm -f fs-test`. It never touches the stack's `finances` volume. To run the integration tests in parallel shards there, give each shard its own copy of the database (`CREATE DATABASE … TEMPLATE "Finances_Test"`), and run two files by themselves: `rebuild-balance-lock.test.ts` counts lock waiters across the whole server, another shard's included (PR #716, PR #719), and `reset-test-db.test.ts` needs the name `Finances_Test`.

**An integration test that creates accounts** deletes them through `deleteTestAccounts(ids)` in [`tests/integration/account-cleanup.ts`](../app/tests/integration/account-cleanup.ts) (Issue #539). A Playwright run or a `next dev` server on the same database gives every open account a balance-history row for today, a test's own included, and that row's foreign key refuses a plain delete of the account. The helper locks the account, then deletes its transactions, its balance history, and the account. It empties the list you pass before it deletes anything, so a cleanup that fails anyway fails one test, not the rest of the file. Delete recurring templates first, since their foreign key is `RESTRICT`.

**An integration test that depends on today** reads it from the database's `CURRENT_DATE`, as the action does, and works out its other dates from that. A run that crosses midnight UTC between that read and the action's own can still see two days, so where that would change the result, the test takes `{ retry: 1 }`, which runs it again with fresh dates (`CROSSES_MIDNIGHT` in [`liability-terms.test.ts`](../app/tests/integration/actions/liability-terms.test.ts), PR #612). Use `retry` for nothing else: it would hide a real race.

**A case added to an older file** follows both rules, whatever the rest of the file does. Some files still delete their accounts by hand, or take today from Node's clock, so switch the whole file first rather than copy it or keep two sets of dates ([`rebuild-balance.test.ts`](../app/tests/integration/queries/rebuild-balance.test.ts), PR #717).

```bash
cd app

# Run all tests
npm test

# Run only unit tests (no DB needed)
npm run test:unit

# Run only component/hook tests (no DB needed)
npm run test:jsdom

# Run only integration tests (requires Finances_Test DB)
npm run test:integration

# Generate coverage report
npm run test:coverage
```

### Rows other runs leave behind

`Finances_Test` keeps what earlier runs, and a walk-through on `npm run dev:verify`, wrote to it, so an integration test can't assume that it holds only the seeds. [`make db-reset`](database.md#refreshing-finances_test-dates-age-out) puts them back.

- **A test that reads `audit_log`** takes a `maxAuditId()` watermark before the action, and reads only the rows above it ([`audit-watermark.ts`](../app/tests/integration/audit-watermark.ts), PR #486). `row_pk` alone matches stale rows once ids are reused.
- **A suite for a table nothing seeds** empties it in `beforeEach`, before any watermark ([`actions/budget.test.ts`](../app/tests/integration/actions/budget.test.ts), Issue #571).
- **A test that sums the whole database** also deletes the rows a killed run left (`clearLeftovers()` in [`queries/budgets.test.ts`](../app/tests/integration/queries/budgets.test.ts), PR #573).
- **A test that compares whole tables** needs `next dev` stopped, or started with `RECURRING_SCHEDULER=off`, and no Playwright run at the same time.
- **A test that creates accounts** deletes them through `deleteTestAccounts(ids)`, as [Running tests](#running-tests) says.

### Tests that run a script

The tests of the pre-commit hook, the `Makefile` and its owner check, and `make db-reset` run the real script with stub programs first on `PATH`, so none can reach a real stack or a real drop (Issue #133).

- **Keep the developer's own settings out.** A script run from the real checkout reads `app/.env.local`, and CI has no such file to show it. Set each variable the script reads from there to `""`, rather than deleting it: dotenv fills in a missing one, and leaves an empty one alone ([`run-reset.ts`](../app/tests/support/run-reset.ts), PR #703). A test that runs `git` drops the `GIT_*` variables and the global config ([`pre-commit.test.ts`](../app/tests/unit/scripts/pre-commit.test.ts)).
- **Run the real programs too.** A stub does only what its author believes the program does. With two of the reset's seed files swapped, every test still passed: only [`ci.yml`](../.github/workflows/ci.yml)'s "Test database reset gate", which runs the real command, fails. For a program CI doesn't have, such as gitleaks for the hook, try it by hand and say so in the pull request.

### The jsdom project

Added by Issue [#296](https://github.com/aellington89/finance-stack/issues/296).
Four devDependencies (`jsdom`, `@testing-library/react`,
`@testing-library/jest-dom`, `@testing-library/user-event`) and no React plugin
— `app/tsconfig.json` sets `"jsx": "react-jsx"`, so Vite's Oxc transform handles
`.tsx` on its own and `@vitejs/plugin-react` would only add Fast Refresh, which
tests do not use.

[`app/tests/jsdom/vitest-setup.ts`](../app/tests/jsdom/vitest-setup.ts) does four
things, and three of them are there because a render throws without them:

| | Why |
|---|---|
| `afterEach(cleanup)` | **The one to know about.** Testing Library registers its own cleanup through the global `afterEach`, but *only* under `globals: true` — and this suite imports `describe`/`it`/`expect` from `"vitest"` instead. Without the explicit call the previous test's tree stays mounted, and the *second* render of a component in any one file starts failing with "found multiple elements". That reads as a bad selector, not a missing teardown. If a test passes alone and fails in a file, start here. |
| `window.matchMedia` stub | jsdom does not implement it, and [`hooks/use-mobile.ts`](../app/hooks/use-mobile.ts) calls it on mount — as does anything reaching it through `useSidebar`. |
| `ResizeObserver` stub | Same, for the `@base-ui/react` primitives. |
| `vi.mock("next/navigation")` | The Next.js runtime the suite replaces rather than exercises, mirroring what [`tests/integration/vitest-setup.ts`](../app/tests/integration/vitest-setup.ts) does with `@/auth`. `usePathname` defaults to `/dashboard`; a test driving a route-dependent branch overrides per call with `vi.mocked(usePathname).mockReturnValue(...)`. |

Two things are **not** rendered, on purpose:

- **The twelve recharts wrappers (`components/charts/*-chart.tsx`).** Not
  because rendering them is hard — they mount fine — but because a mounted
  chart renders *nothing*. `ResponsiveContainer` has no layout under jsdom, so
  the DOM comes back as `{svg: 0, rect: 0, text: 0}`: the container element and
  no chart inside it. A test of the chart can therefore assert only the card
  title, while the coverage report credits 41% of the file. They are excluded
  from the denominator instead, and their logic lives in tested `.ts` siblings —
  `waterfall-bars.ts`, `debt-waterfall-bars.ts`, `waterfall-axis.ts`,
  `timeseries-pivot.ts`, `accounting-axis.ts`, `budget-cap-line.ts`.
  `gauge-badge.tsx`, the one hand-rolled SVG in that directory, *is* rendered and
  tested.

  One test does draw them.
  [`chart-accessible-names.test.tsx`](../app/tests/unit/components/chart-accessible-names.test.tsx)
  mocks `ResponsiveContainer` to a fixed 800×400 so recharts draws a real SVG,
  then asserts each chart's accessible name and `<desc>`
  ([Issue #144](https://github.com/aellington89/finance-stack/issues/144)).
  Only a drawn chart can show that: the name is the text recharts writes into
  the SVG's `<title>`, and `Treemap` proves a prop is no guarantee. Its types
  reject `title`, and forced past them it never reaches the SVG. For
  `budget-history-chart.tsx` it also asserts what the chart draws: its bars,
  icons, gaps, cap line, period-switch labels, and tooltip
  ([Issue #560](https://github.com/aellington89/finance-stack/issues/560)). A
  bar's icon appears only once its animation ends, so those cases stub
  `matchMedia` to match reduced motion, except the two that check a redraw with
  the same months keeps the icons, which wait for the animation. The coverage
  exclusion stands. Drawing a
  chart runs its axis formatters, but the other eleven are asserted by name only,
  so those statements would count with no assertion behind them, and the budget
  chart's logic is in `budget-chart-view.ts` and `budget-cap-line.ts`, which are
  measured.

  A wrapper's markup outside the chart does render.
  [`expenses-category-chart.test.tsx`](../app/tests/unit/components/expenses-category-chart.test.tsx)
  asserts the donut's legend, whose percents come from
  `lib/metrics/category-share.ts`, also measured
  ([Issue #712](https://github.com/aellington89/finance-stack/issues/712)).
- **Anything reaching `next-auth`.** It does not resolve under vitest's jsdom
  environment (`Cannot find module 'next/server'`). Components whose children
  import a server action cut the chain with a `vi.mock` of the action module —
  see [`transaction-list.test.tsx`](../app/tests/unit/components/transaction-list.test.tsx).

**Responsive layout is out of reach here.** jsdom has no layout engine and
evaluates neither media nor container queries (the `matchMedia` stub above
answers `matches: false` to every query), so a test can pin the responsive
classes a row carries but never show that the row actually stacks.
[`debt-mix-breakdown.test.tsx`](../app/tests/unit/components/debt-mix-breakdown.test.tsx)
and the [`transaction-form`](../app/tests/unit/components/transaction-form.test.tsx)
and [`account-form`](../app/tests/unit/components/account-form.test.tsx) tests
do exactly that; the stacking itself is a browser check, at the widths the
classes are meant to switch on
([Issue #145](https://github.com/aellington89/finance-stack/issues/145)). Pin
with `toHaveClass`, which matches whole class names. A substring check such as
`className.toContain("grid-cols-2")` also matches `@md:grid-cols-2`, so it
cannot assert that a class is absent.

**A component that no page renders yet is checked in a temporary mount.** When an
issue's parts build a component before the part that puts it on a page, mount it
on that page, uncommitted, with its real action, and drive it in a browser.
[Issue #608](https://github.com/aellington89/finance-stack/issues/608)'s parts did
this, and it showed what jsdom can't: a 13-digit limit cut off inside its input
when two fields sat side by side
([PR #621](https://github.com/aellington89/finance-stack/pull/621)). Remove the
mount and the rows it wrote before committing.

**Server rendering and hydration are in reach, and a `useSyncExternalStore`
hook needs both** ([Issue #193](https://github.com/aellington89/finance-stack/issues/193)).
`renderToString` from `react-dom/server` produces the HTML a server would send,
and `render(ui, { container, hydrate: true, onRecoverableError })` hydrates it,
so a test can assert that the first client render agrees with the server (no
recoverable error, no `console.error`) and what the component shows afterwards.
[`use-mobile.test.tsx`](../app/tests/unit/hooks/use-mobile.test.tsx) does both.
For a hook built on `useSyncExternalStore` they are not optional: its
`getServerSnapshot` is called only by a server render or a hydration, never by
`renderHook`, so without them that function goes uncovered and the `hooks/**`
threshold fails — 4 of 5 functions is 80% against a floor of 98. One limit:
jsdom still has a `window` during `renderToString`, so code that branches on
`typeof window` takes its client path there. What keeps client state out of
server HTML in such a test is the server snapshot, not the missing global.

A text field in a form the server renders needs a hydration test too: React
never hears about text typed before it hydrates
([Issue #614](https://github.com/aellington89/finance-stack/issues/614)).
[`hydrateAfterTyping()`](../app/tests/jsdom/hydrate-after-typing.tsx) renders on
the server, puts the text in, and then hydrates. Change another field before
asserting: the text stays on screen until the first re-render, so a check made
straight after hydration passes with the bug in place.

The form can also be submitted before it hydrates, so the visible field carries
the `name`: a hidden copy of its value would still be empty
([Issue #625](https://github.com/aellington89/finance-stack/issues/625)).
`typeBeforeHydration()`, in the same file, returns the page at that point. Assert
`new FormData(form).getAll(name)`, which also catches a hidden copy left beside
the field.

`hydrateAfterTyping()` fails on a hydration mismatch, but both of its renders
read the same clock, so it can't see one caused by the server's date differing
from the browser's ([Issue #662](https://github.com/aellington89/finance-stack/issues/662)).
To test that, fake `Date` alone (`vi.useFakeTimers({ toFake: ["Date"], now })`),
call `typeBeforeHydration()`, move the date with `vi.setSystemTime()`, and
hydrate the container yourself.

**A toast doesn't mean the form has re-rendered.** A form's effect calls the
toast and its state setters together, so a test that waits for the toast mock can
read a field before the re-render that clears it. Wait for the field itself:
`await vi.waitFor(() => expect(field).toHaveValue(""))`. Checked straight after
the toast, "clears the description after a successful save"
([`transaction-form.test.tsx`](../app/tests/unit/components/transaction-form.test.tsx))
failed 6 of 12 runs under CPU load
([PR #622](https://github.com/aellington89/finance-stack/pull/622)).

**A dialog takes the focus just after it opens.** A test that types into one straight
away can lose characters to that move. Wait until the focus is on a control inside the
dialog, not on the dialog itself, as
[`amount-fields.test.tsx`](../app/tests/unit/components/amount-fields.test.tsx) does.
Without that wait, one or two of its four dialog cases failed in each of 6 runs
([PR #660](https://github.com/aellington89/finance-stack/pull/660)).

**Accessibility contracts are queried the way assistive tech finds them**
([Issue #144](https://github.com/aellington89/finance-stack/issues/144)). An
expandable row's toggle is `getByRole("button", { name: "Current Asset",
expanded: false })`, reached with `user.tab()` rather than `.focus()`, which
also succeeds on a `tabindex="-1"` element that Tab skips. A chart is
`getByRole("application", { name })`, or `getByRole("img", { name })` for the
treemaps and gauges. A `data-testid` would still match with the role or the
name missing, and those are the bugs these tests exist to catch.

**Color contrast is a model, calibrated against axe**
([Issue #362](https://github.com/aellington89/finance-stack/issues/362)).
jsdom has no layout or paint, so axe's `color-contrast` rule cannot run in a unit
test. [`destructive-contrast.test.ts`](../app/tests/unit/components/destructive-contrast.test.ts)
works out the ratio itself instead. It reads the theme tokens from `globals.css`
and the tint alphas from the Button and Badge variants' own class strings, then
blends them in 8-bit sRGB the way the browser paints them. That is what keeps
the hand-set `--destructive` from going back to upstream's failing value
unnoticed. The token reader and the ratio math are in
[`color-contrast.ts`](../app/tests/support/color-contrast.ts), for any test that
needs them:
[`utilization-bands.test.ts`](../app/tests/unit/components/utilization-bands.test.ts)
holds the credit utilization colors to 3:1 with them, and
[`budget-cap-line.test.ts`](../app/tests/unit/components/budget-cap-line.test.ts)
the month-by-month budget chart's. The destructive test also has to match axe's
live readings from #148, so the arithmetic cannot drift away from what the
browser shows. The authority is still axe in a real browser, except
for SVG text, such as a gauge's figure: axe reports it as `incomplete`, never as a
violation, so a clean run says nothing about it
([Issue #657](https://github.com/aellington89/finance-stack/issues/657)). Read the
`<text>`'s computed `fill` and the card's background in the running app, and work
out the ratio from those. When a theme value changes, re-measure on the
production build with a temporary spec that injects `axe.min.js` through
`page.evaluate`, which the nonce CSP allows where `addScriptTag` is refused.
Delete the spec afterwards; it is not part of the suite.

One convenience worth knowing: every `next/navigation` export is a `vi.fn()`,
so a test steers `usePathname` with
`vi.mocked(usePathname).mockReturnValue("/dashboard/assets")` and asserts on
navigation by reading back the router the component itself received —
`vi.mocked(useRouter).mock.results.at(-1)!.value.push`. Calling `useRouter()`
from the test body instead is a `react-hooks/rules-of-hooks` lint error.

## Importer tests

The importer is Python, so it sits outside Vitest entirely — a separate suite,
a separate runner, and no part of the Node coverage thresholds below.

```bash
pip install -r importer/requirements-dev.txt
cd importer
pytest tests
```

| File | Covers | Requires DB? |
|---|---|---|
| `tests/test_poll.py` | The dispatch loop — dedup, quarantine, backoff, error classification, the lookup preflight, the heartbeat and its healthcheck | No |
| `tests/test_lookups.py` | Name-based PK resolution — missing rows, ambiguous names, last-4 collisions | No |
| `tests/test_import_log.py` | The `import_log` constraints and the importer's privileges | Yes (`Finances_Test`) |
| `tests/test_balance_rebuild.py` | That an import rebuilds the balances of every account it touched, rolls them back with a failed file, and skips a file whose rebuild lock is busy | Yes (`Finances_Test`, and `ADMIN_DATABASE_URL`) |
| `tests/test_lookups_live.py` | That the lookup maps match the schema, and that no two reference rows share a name | Yes (`Finances_Test`) |

The integration half is **skipped, not failed**, when its URLs are unset, so a
bare `pytest tests` is always green and useful. Every file in it needs
`IMPORTER_DATABASE_URL`, and `test_balance_rebuild.py` also needs
`ADMIN_DATABASE_URL`: with only the importer URL set, its three tests skip and
the run stays green. Set both to run all of it:

```bash
export IMPORTER_DATABASE_URL='postgresql://finance_importer:<pw>@localhost:5432/Finances_Test'
export ADMIN_DATABASE_URL='postgresql://postgres:<pw>@localhost:5432/Finances_Test'
pytest tests
```

It connects as `finance_importer` rather than as the superuser on purpose. The
append-only guarantee on `import_log` is a *privilege*, so asserting it from a
role that holds `UPDATE` anyway would prove nothing. `ADMIN_DATABASE_URL` does
what `finance_importer` can't, which is the point: it cleans up the rows the two
`test_import_log.py` commit tests leave behind, and in `test_balance_rebuild.py`
it creates and removes the throwaway accounts, reads their balance history, runs
the reference rebuild, and holds the account's rebuild lock.

Both halves run in CI's `ci` job, after the migrations, seed and grants have
been applied — which is also what makes the integration half a live check that
`init-db/roles/02-grants.sql` was applied correctly.

### Proving these can fail

The two behaviors most worth distrusting are invisible in a passing run, so
both were checked by mutation rather than by inspection. In `importer/poll.py`:

- Move the `record_failure(...)` call *above* the `conn.rollback()` in
  `process_file` — `test_failure_is_recorded_only_after_the_rollback` goes red.
  Without that ordering the quarantine row rolls away with the parser's work and
  the file is retried on every poll forever.
- Make `is_connection_error` return `False` unconditionally —
  `test_connection_error_propagates_and_quarantines_nothing` goes red. Without
  the distinction, a routine Postgres restart quarantines every good file in the
  drop folder.

Three more were added with the lookup resolution in Issue
[#273](https://github.com/aellington89/finance-stack/issues/273), each of which
removes a *silent* wrong answer rather than a crash:

- Make `preflight_lookups` return `True` before it reads `REQUIRED_LOOKUPS` —
  `test_a_missing_declared_row_skips_the_type_without_opening_a_file` and
  `test_a_stale_map_is_reloaded_before_the_preflight_refuses` go red. Without the
  check a missing category is found one document at a time, as a quarantine each.
- Delete the ambiguity guard from `lookups.resolve` —
  `test_resolve_refuses_an_ambiguous_name` goes red. None of these name columns
  has a `UNIQUE` constraint, so without it a duplicated name resolves to
  whichever row Postgres read last.
- Make the `len(candidates) > 1` branch in `resolve_account_by_last4`
  unreachable — three `test_last4_*` cases go red. That is the old behavior
  exactly: a replaced card silently redirects a net-pay distribution.

The heartbeat added in Issue
[#132](https://github.com/aellington89/finance-stack/issues/132) fails in the
other direction: a wrong beat reports a stuck importer as healthy, which looks
exactly like a working one. Five mutations of `importer/poll.py`, each of which
goes red:

- Beat at the top of every `while` iteration in `poll()`, or in its `except`
  branch — `test_a_failed_cycle_writes_no_heartbeat_and_clears_the_last_runs`
  goes red. Either way a loop that fails every cycle, such as one with a wrong
  `FINANCE_IMPORTER_DB_PASSWORD`, stays healthy forever.
- Delete the `heartbeat.clear()` at the start of `poll()` — the same test goes
  red, on the file it plants first. `docker restart` keeps `/tmp`, so without
  the clear a beat from the last run vouches for a process that has done
  nothing.
- Delete the beat after the closing `conn.rollback()` in `poll_once` —
  `test_an_empty_sweep_still_beats` and three others go red. An idle importer
  would then go unhealthy every few minutes.
- Delete the per-file beat — `test_a_sweep_beats_after_every_file_and_once_at_the_end`
  and `test_a_lost_connection_ends_the_beats` go red. A long first sweep after a
  restart would then read as a stall.

## Coverage

`npm run test:coverage` runs all three projects, merges the maps, and **fails if
any threshold is missed** (Issue [#142](https://github.com/aellington89/finance-stack/issues/142)).
CI runs exactly this command, as a single `Tests (with coverage)` step — the
halves are not run separately there, because a threshold over any one alone
measures the wrong thing: `lib/queries` and `lib/actions` are mostly covered by
the integration project, and the `.tsx` files under `components/` sit near 0%
until the jsdom project runs.

Thresholds are the measured baseline minus two points, rounded down. Two points
absorbs ordinary jitter; anything larger absorbs a regression.

| Scope | Statements | Branches | Functions | Lines |
|---|---|---|---|---|
| Global | 84 | 73 | 77 | 84 |
| `lib/**/*.ts` | 83 | 71 | 80 | 84 |
| `scripts/**/*.ts` | 97 | 90 | 98 | 97 |
| `components/**/*.ts` | 97 | 94 | 98 | 97 |
| `components/**/*.tsx` | 74 | 63 | 66 | 76 |
| `hooks/**/*.ts` | 98 | 98 | 98 | 98 |

Baseline they were derived from, measured 2026-09-23 over the merged run (1066
tests, 93 files, 2677 statements): **86.1 / 75.1 / 79.9 / 86.8**. Branches is
the weak metric across every scope and the one to watch. To raise a threshold,
run the merged suite, take the new number, subtract two, and update
`app/vitest.config.ts` **and this table** in the same commit —
`thresholds.autoUpdate` is deliberately off, because it rewrites the config from
inside a CI run and the resulting diff has no author and no reason.

> **The denominator grew 62% and the number held.** Issue
> [#296](https://github.com/aellington89/finance-stack/issues/296) brought the
> React tree into the map — 1649 → 2677 statements — and the global went
> 88.3 → 86.1. That is the point of the exercise: the old figure was high partly
> because it was not asking the components anything. `lib/**/*.ts` and
> `scripts/**/*.ts` are untouched by #296 and still hold at their #142 values;
> raising them to what they now measure belongs in its own diff.

### What is measured, and what is not

The denominator is *the surface the suite can actually reach* — not "all
source". Padding it with files no test can execute makes the percentage a
constant rather than a gate, and a constant cannot detect a regression.

In: `lib/**/*.ts`, `app/api/health/**/*.ts`, `components/**/*.ts`,
`components/**/*.tsx`, `scripts/**/*.ts`, `hooks/**/*.ts`, `instrumentation.ts`
— **93 files, 2677 statements** at the 2026-09-23 baseline.

Out, and why:

| Excluded | Why |
|---|---|
| `components/ui/**/*.tsx` | **Generated, not authored.** `npx shadcn add <name>` rewrites these 24 files wholesale — `ui/chart.tsx` even carries a "DIVERGES FROM UPSTREAM" notice for the one place we edited it — so gating them would turn a routine re-generation into a CI failure with no bug behind it. They still *execute*, inside the components that are gated; they are simply not held to a number. The one thing this would have dropped is `chartColorVars`, whose key filter is the security half of [#237](https://github.com/aellington89/finance-stack/issues/237); it now lives in the sibling `ui/chart-colors.ts` and stays in the denominator. |
| `app/(app)/**` | Next.js pages and layouts — not in `include` at all, and covered by [#141](https://github.com/aellington89/finance-stack/issues/141)'s [E2E suite](#end-to-end-tests) rather than by unit tests. Playwright reports no coverage into this map and is not meant to. |
| `auth.ts`, `proxy.ts` | Framework wiring the suite *replaces*: `vitest-setup.ts` mocks `@/auth` wholesale, so `auth.ts` can never report anything but 0% however well tested its dependents are. |
| `lib/db/index.ts` | The `pg` Pool singleton — construction, no branches worth gating. |
| The five `scripts/` entrypoints | argv-parsing and stdout shells. The logic each wraps lives in a sibling module (`audit-allowlist-core.ts`, `check-changelog-core.ts`, `docs-index-check.ts`, `seed-reference-check.ts`) which stays in and sits near 100%. |
| `**/*.test.ts`, `**/*.test.tsx` | Belt-and-braces rather than load-bearing, and worth saying so: `tests/` is not in `include` and anchored globs cannot reach it. Verified by removing them and re-measuring — 2677 statements either way. Kept because vitest 4's substring matching *did* pull them in (see [trap 2](#three-glob-traps)). |
| `components/charts/*-chart.tsx` | **The twelve recharts wrappers, because a test of one cannot assert anything about their logic.** They render through `ChartContainer` → `ResponsiveContainer`, which has no layout under jsdom: a mounted chart produces `{svg: 0, rect: 0, text: 0}` — the container element and nothing inside it. Measured, not assumed. A render test therefore buys 41% of the file's statements, 2 of its 8 functions and **0% of its branches** while asserting only the card title. The `-chart.tsx` suffix is load-bearing: it keeps `gauge-badge.tsx`, the one hand-rolled SVG here, *in* the denominator, where it renders fully and is tested. The one test that draws them, [#144](https://github.com/aellington89/finance-stack/issues/144)'s accessible-name check, asserts only the name of eleven. It runs their axis formatters on the way without asserting on them, so it does not change the case. It also asserts what the twelfth, `budget-history-chart.tsx`, draws ([#560](https://github.com/aellington89/finance-stack/issues/560)), but that chart's logic is in `budget-chart-view.ts` and `budget-cap-line.ts`, which are measured. [`expenses-category-chart.test.tsx`](../app/tests/unit/components/expenses-category-chart.test.tsx) asserts the donut's legend, which is markup outside the chart, and its percents come from `lib/metrics/category-share.ts`, also measured ([#712](https://github.com/aellington89/finance-stack/issues/712)). |

**What Issue [#296](https://github.com/aellington89/finance-stack/issues/296)
changed here.** `**/*.tsx` and `hooks/**` used to head this table, on the
grounds that nothing could render React. The jsdom project can, so both came
in:

- `components/**/*.tsx` — 30 files at **77.0%**, which is #142's deferred
  "~70% for components" criterion, met. It first entered the denominator at
  28.8%; what moved it was emptying the chart files of logic (below) and
  writing render tests for everything else. Every file now has one. The last
  was `app-sidebar.tsx`, which gained one with its landmark fix in
  [#358](https://github.com/aellington89/finance-stack/issues/358).
- `hooks/**/*.ts` — note the old `hooks/**` exclusion was itself
  belt-and-braces, since no `include` glob ever reached it. Measuring it meant
  *adding* `hooks/**/*.ts` to `include`, not just deleting an exclude entry.
- `components/**/*.ts` went from two incidental helpers to nine modules, all of
  them logic lifted out of `.tsx` components: the tile and bar builders
  (`debt-mix-tiles.ts`, `liquidity-tiles.ts`, `waterfall-bars.ts`,
  `debt-waterfall-bars.ts`), the shared timeseries pivots
  (`timeseries-pivot.ts`), the accounting axis formatters
  (`accounting-axis.ts`) and `chart-colors.ts`. Its threshold rose from
  78/85/82/78 to 97/94/98/97.

**Excluding the charts is what made the rest honest, and the order matters.**
The chart files were emptied *first*: eleven grouping arms of axis formatting,
three timeseries pivots and two bar builders moved into tested `.ts` siblings,
and eighteen byte-identical copies of `formatCurrency` / `formatCurrencyCompact`
/ `formatDate` / `parseDate` were consolidated into `lib/format/`. What is
excluded now is declarative recharts markup with no logic left in it. Excluding
them before that work would have hidden real code behind a plausible reason.

### Three glob traps

All three are live in `app/vitest.config.ts`, all three have already caused a
silent misconfiguration, and the comments there restate them. In short:

1. **Coverage globs resolve against `app/`, not the repo root.** `app/api/health/**`
   means `app/app/api/health/` on disk. Getting it backwards matches nothing,
   which reads in a report as "that code is uncovered" rather than as a broken
   pattern.
2. **`coverage.include` globs are anchored and mean exactly what they say — but
   they did not always.** Under vitest 4 they were applied with picomatch's
   `contains: true`, matching against any *substring* of the absolute path, so
   `components/**/*.ts` also matched `card.tsx` (because
   `components/ui/card.ts` is a substring of `.../components/ui/card.tsx`) and a
   blanket `**/*.tsx` exclusion was the only thing holding the React tree out of
   the report. **vitest 5 dropped that behavior.** Issue #296 found out the
   hard way: removing the blanket exclusion moved the denominator by 11
   statements, and the 41 component files only appeared once
   `components/**/*.tsx` was added to `include` explicitly. If a `.tsx` file
   looks uncovered but is absent from the report altogether, this is why.
   — The same change made `coverageConfigDefaults.exclude` an empty array
   (it used to hold `**/node_modules/**` and `**/[.]**`). Nothing relies on it
   now: what keeps `node_modules` and `.next/standalone` — which contains a
   full second copy of `components/` — out of the map is simply that every
   `include` glob is anchored.
3. **Threshold globs are anchored too**, matched against the path relative to
   `app/`. This used to be the *opposite* of how `include` behaved and is now
   the same rule, so the two halves of the config finally agree. It still means
   `components/**/*.ts` gates the `.ts` helpers only and never the `.tsx`
   components. And the global block is not "everything the globs did not
   match": vitest evaluates it over every file in the map, glob-matched ones
   included, so those four numbers are additional assertions rather than a
   partition.

A fourth, now fixed: parentheses are extglob syntax, so the old
`exclude: ["app/(app)/test-ui/**"]` matched **nothing** and the dev playground
page was counted for as long as it existed. Escape them (`app/\(app\)/…`) or
avoid path segments that need it.

## End-to-end tests

The main [Playwright](https://playwright.dev/) spec, `money-path.spec.ts`, drives
one path through a real browser against the real build: sign in → create an account with an opening
balance → post a transaction → assert the dashboard Net Worth KPI moved by
exactly the amount posted ([Issue #141](https://github.com/aellington89/finance-stack/issues/141)).

```bash
cd app
npm run test:e2e        # headless; builds the app and starts it on :3100
npm run test:e2e:ui     # the Playwright UI runner, for writing or debugging one
```

**Every piece of that path is already covered in isolation — the wiring between
them was not, and that is the whole reason this suite exists.**
[`tests/integration/actions/transaction.test.ts`](../app/tests/integration/actions/transaction.test.ts)
calls `submitTransaction()` with a hand-built `FormData` and a mocked session;
[`tests/integration/queries/rebuild-balance-function.test.ts`](../app/tests/integration/queries/rebuild-balance-function.test.ts)
checks the rebuild SQL. Neither can fail on a renamed form field, a page that stopped
revalidating, a proxy redirect, or a KPI reading the wrong point of the series.
So the spec asserts only on what a person can see, and it reaches the database
directly in exactly two places — creating the sign-in user, and deleting what
the run created.

**It is one path on purpose.** The issue asked for one critical happy path
rather than coverage, and every spec past the first starts costing more
maintenance than it catches regressions, unless nothing but a browser can catch
what it checks.

### The exceptions

Six more specs bend that rule, each because its acceptance criteria are facts
about a browser that no unit or integration test can see:

- [`e2e/csp.spec.ts`](../app/e2e/csp.spec.ts): the nonce-based CSP, as a browser
  applies it (below).
- [`e2e/today-balances.spec.ts`](../app/e2e/today-balances.spec.ts): a tab
  click to Liabilities or to Dashboard → Accounts lists an account added since the
  dashboard loaded. Whether the layout that would give it its first balance renders
  is decided only by the App Router's client-side state
  ([#408](https://github.com/aellington89/finance-stack/issues/408),
  [#711](https://github.com/aellington89/finance-stack/issues/711)).
- [`e2e/sidebar-state.spec.ts`](../app/e2e/sidebar-state.spec.ts): a collapsed
  sidebar survives a reload (below).
- [`e2e/chart-tab-order.spec.ts`](../app/e2e/chart-tab-order.spec.ts): Tab
  doesn't stop on a chart's internal drawing layers (below).
- [`e2e/row-actions-visibility.spec.ts`](../app/e2e/row-actions-visibility.spec.ts):
  buttons revealed by hovering a row also show for keyboard focus and on a touch
  screen (below).
- [`e2e/accounts-layout.spec.ts`](../app/e2e/accounts-layout.spec.ts): the
  Accounts page shows every account's name whole (below).

#### `csp.spec.ts`

The nonce-based CSP ([#237](https://github.com/aellington89/finance-stack/issues/237))
has acceptance criteria that are facts about a browser and nothing else: whether
Next stamped its nonce onto its own inline scripts, whether the theme script was
refused, whether anything on the page reported a violation. A unit test can
assert the policy *string* — and
[`tests/unit/lib/security/csp.test.ts`](../app/tests/unit/lib/security/csp.test.ts)
does — but getting this wrong produces a blank page in production, which is
exactly the class of failure the E2E gate exists for.

It also avoids the cost that made one path the rule. It writes nothing to the
database, so it needs no teardown and cannot race the money path; it reuses the
session `auth.setup.ts` already establishes; and it runs in about three seconds.

The production build matters more here than anywhere else in the suite: **the
nonce only exists in one.** `next dev` serves a policy with `'unsafe-inline'`
instead (see [Security headers](deployment.md#security-headers)), so a spec run
against a dev server would pass while testing the opposite of what ships.

#### `sidebar-state.spec.ts`

[`e2e/sidebar-state.spec.ts`](../app/e2e/sidebar-state.spec.ts)
([#118](https://github.com/aellington89/finance-stack/issues/118)) bends the rule
for the same reason. The sidebar comes back collapsed because the client writes a
`sidebar_state` cookie and the `(app)` layout reads it on the next request, and
the criteria are browser facts: the cookie goes back with `samesite=lax` and a
one-year max-age, and the server's HTML is already collapsed, so the page never
paints expanded and slides shut. Collapsed, the sidebar is `inert`, so the first
Tab lands on the toggle rather than on links nobody can see. The jsdom tests in
[`app-sidebar.test.tsx`](../app/tests/unit/components/app-sidebar.test.tsx) cover
the layout's read and the string the client writes, but only a browser stores that
string as a cookie and sends it back on the next request.

It reads the first paint from the server HTML (`page.request.get`, which shares
the context's cookies), not from `toHaveAttribute` after a reload, which retries
long enough to pass a sidebar that slid shut. Like `csp.spec.ts`, it writes
nothing to the database and reuses the saved session; each test's fresh context
keeps its cookie away from the other specs.

#### `chart-tab-order.spec.ts`

[`e2e/chart-tab-order.spec.ts`](../app/e2e/chart-tab-order.spec.ts)
([PR #538](https://github.com/aellington89/finance-stack/pull/538)) guards a
recharts behavior that only Chromium shows. recharts draws each chart into portal
`<g>` layers, React attaches focus listeners to portal containers, and Chromium
then makes a bare `<g>` tabbable: on recharts 3.11.0, Tab stopped 12 times inside
the dashboard's charts with nothing to act on. jsdom has no such behavior, so
[`chart-accessible-names.test.tsx`](../app/tests/unit/components/chart-accessible-names.test.tsx)
passes on either version, and a count of `[tabindex]` attributes points the wrong
way, because the fix adds `tabindex="-1"` to every layer. The spec walks Tab until
focus wraps, on `/dashboard` (no stop inside a chart) and `/dashboard/liabilities`
(one stop on each chart's `svg.recharts-surface`, which recharts makes focusable
for keyboard access). Like `csp.spec.ts`, it writes nothing to the database and
reuses the saved session.

#### `row-actions-visibility.spec.ts`

[`e2e/row-actions-visibility.spec.ts`](../app/e2e/row-actions-visibility.spec.ts)
([#525](https://github.com/aellington89/finance-stack/issues/525)) checks the
Edit and Delete buttons on the Categories page's rows, and the Delete on a saved
date range, which sit at opacity 0 until the row is hovered. Its criteria are
which media query and `:focus-visible` match, and what opacity the stylesheet
then computes: the buttons show while one has keyboard focus, show without any
interaction where there's no hover, and still show and hide with the mouse. A
dialog canceled with the mouse hands focus back to its button, which must not
keep the row's buttons showing. It also checks that no row pushes a button out
of its card, or a saved range's Delete off its row, where opacity 1 would show
nothing, that at phone and tablet widths a category's name isn't cut short to
make room for its role, and that at 1024px, where the two cards sit side by side
again, a name beside a role badge keeps some width and a role too long for its
line wraps rather than being cut short. jsdom applies no stylesheet, matches no
media query, and lays nothing out, so only a browser can answer.

The touch tests run with `isMobile` and `hasTouch`, where Chromium reports
`(hover: none)`, and each asserts that first, so an emulation that stopped doing
so fails rather than passing on nothing. For the row buttons it reads
`/settings/categories` only: `/settings/admin` uses the same card, but every row
it shows on `Finances_Test` is locked. It writes nothing to the database; the
saved range is set in the context's `localStorage`.

#### `accounts-layout.spec.ts`

[`e2e/accounts-layout.spec.ts`](../app/e2e/accounts-layout.spec.ts)
([#528](https://github.com/aellington89/finance-stack/issues/528)) lays out
`/accounts` at widths from a phone to 1440px, with the sidebar open and, from
768px, collapsed. Its criteria are what's on screen: every account name,
identifier and balance shows whole rather than past an edge that clips it, a
name takes a click, each balance stays in its type's box, nothing scrolls
sideways, a name wraps only once it has its row's whole line, and each balance's
figure ends at the row's right edge. It also checks which arrangement each width
gets, since container queries decide that from the room the page has:
**Liabilities** beside **Assets**, with its two cards the same height, or below
them, and how many cards across, and that the page takes the full width below
1024px. A second pass writes a long unbroken name and identifier, a balance in
the millions, and a closed account's status into the page, so the result doesn't
turn on how wide the seeded text is. It writes nothing to the database.

### How it runs

| | |
|---|---|
| Database | `Finances_Test`, seeded from `init-db/seeds/` — the same fixture the integration project uses |
| App | The **production** build: `npm run build` then `next start` on port **3100** |
| Auth | One real sign-in in [`e2e/auth.setup.ts`](../app/e2e/auth.setup.ts), saved as `storageState` and reused |
| Isolation | One worker, no parallelism |
| Cleanup | Global teardown deletes the run's accounts, transactions, balance rows and user |
| Scheduler | Off: `webServer.env` sets `RECURRING_SCHEDULER=off` |

Five of those are decisions rather than defaults:

- **`Finances_Test`, not a database of its own.** It is already "a fixture DB
  seeded from `init-db/`", and a second provisioning path would be a second
  thing to keep in step with `init-db/seeds/` and with
  `app/scripts/migrate-and-seed.sh` (which hardcodes `Finances_Test`). The
  guard that refuses to run against anything else is shared with the
  integration project — [`tests/support/assert-test-database.ts`](../app/tests/support/assert-test-database.ts),
  which is where it moved to so the two cannot drift.
- **The production build, not `next dev`.** Turbopack compiles a route on first
  hit, which is slower and flakier, and the dev CSP differs from the shipped one
  (`'unsafe-eval'`, `ws:` in `next.config.ts`). `next start` prints a
  `does not work with "output: standalone"` notice and then works — that notice
  is deployment advice, not a failure.
- **Port 3100.** 3001 is bound by the `start` script *and* by the `finance-app`
  container, so a suite on that port either fights the running stack or passes
  by testing it instead of the build under test. 3003 is the dev-verify port
  (`npm run dev:verify`), and the same goes for it: Playwright reuses a server
  it finds on its port outside CI, so a suite there would test the dev server.
- **The KPI assertion is a delta, not an absolute.** The mock seed generates
  twelve months relative to `CURRENT_DATE`, so Net Worth has no fixed value; the
  spec reads the headline before and after and asserts the difference. A broken
  rebuild therefore fails as *"the KPI did not move"*.
- **The recurring-transaction scheduler is off** (Issue #135). The app runs it
  30 seconds after boot and then hourly ([Database → Recurring
  Transactions](database.md#recurring-transactions)). A template falling due
  during the run would move the very Net Worth delta the spec asserts on.
  `register()` in `instrumentation.ts` logs that it is disabled. Nothing seeds a
  template, so this guards a template left behind by a local experiment.
  Locally, Playwright reuses a server already listening on its port, and
  `webServer.env` never reaches it, so start such a server with
  `RECURRING_SCHEDULER=off` too. CI always starts its own.

  A dev server (`next dev`) against `Finances_Test` *does* run the scheduler.
  Start it with `RECURRING_SCHEDULER=off` when that matters. Its timer also
  keeps running the code it booted with until the server restarts. Integration
  tests never load `instrumentation.ts`; they call the materializer directly
  with an injected `today`.

The account type the spec picks (`Checking Account`) matters more than it looks:
it is in `account_type_category` 1, and `getCurrentNetWorth()` excludes category
2 (Restricted Asset) from Net Worth. A restricted type would make the delta zero
and the assertion vacuous.

### Proving the gate can fail

A test that has never failed is a claim, not a gate. Break the rebuild and watch
it go red:

```bash
cd app
# In lib/actions/transaction.ts, comment out the rebuildAccountBalances() call
# in the insert helper that submitTransaction's auditedTransaction block calls.
npm run test:e2e
```

The transaction is still written and the toast still says it succeeded — what
stops is the balance history behind it, so the account's own row never leaves
the opening balance:

```
1) [chromium] › money-path.spec.ts › … › the rebuild reaches the account's own balance

  Error: expect(locator).toContainText(expected) failed
  Expected substring: "$913.11"
  Received string:    "E2E Money Path 1788030328539Open$1,234.56"
```

That is the shape to expect: the failure lands on the *account row* step, one
step before the KPI, because both read the same `account_balance_history` rows
and the account page is checked first. Revert, re-run, confirm green. Do the
same after any change to `lib/queries/rebuild-balance.ts` — this suite is the
only thing that would notice the rebuild silently stopping.

### Selectors, and the a11y fix underneath them

The combobox and currency fields were built as a *hidden* input carrying the
`name` plus a visible control carrying the value, and `<Label htmlFor={name}>`
pointed at the hidden input's `name` — which is not an `id`, so those fields had
no accessible label at all. #141 fixed that (`id` on the visible control) rather
than working around it with structural locators, so the spec addresses them the
way a screen reader does: `getByLabel("Account Type *")`. **Initial Balance** and
New Transaction's **Amount** no longer have a hidden input: the visible field
carries the `name` (#625).

Two things follow for anyone editing those forms. The combobox list is rendered
through a **portal**, so an option locator is page-level and not scoped inside
the `<form>`. And `DatePicker` was deliberately left alone — its trigger is a
button, needing a different fix, and no test drives it: the transaction form
already defaults to today, which is also what puts the balance row at
`CURRENT_DATE`.

### When a local run fails in a way that makes no sense

`reuseExistingServer` is on locally (and off in CI), which is what keeps
`test:e2e:ui` iteration fast — but it means **anything already listening on 3100
becomes the app under test**, including a `next start` left over from an earlier
session. A stale server whose `.next` has since been rebuilt underneath it
serves chunks that no longer exist, so every dynamic page renders the
`app/(app)/error.tsx` boundary. The suite then fails on whichever locator came
first, with a page snapshot reading `heading "Something went wrong"` — which
looks like a broken selector and is not one.

Check the port before believing the failure:

```bash
ss -lptn 'sport = :3100'    # expect no output between runs
```

### In CI

A separate `e2e` job in [`ci.yml`](../.github/workflows/ci.yml), for the same
reason the `image` job is separate: it needs a Next build and a browser download
that the database gates have no use for, and a failure should read as "the money
path broke" — or "the CSP broke" — rather than as one more red step in
a long job. It stands
`Finances_Test` up from the same `init-db/` files as the `ci` job, but skips the
service roles and the grant matrix — the app connects as `postgres` here, as the
integration suite does and for the reasons in [Database role gate](#database-role-gate)
above. On failure it uploads the Playwright HTML report, with the trace and
screenshot of the failing step.

Locally the browser needs its system libraries once:

```bash
npx playwright install --with-deps chromium   # --with-deps needs sudo
```

If installing those system-wide is not an option, Playwright's own image already
has them, and `--network host` lets it reach both Postgres on 5433 and the app
it starts on 3100. Run it from the repository root. The command takes the image
tag from the installed `@playwright/test`, because a mismatch means the browser
the image ships is not the one the client drives:

```bash
docker run --rm --network host --user "$(id -u):$(id -g)" -e HOME=/tmp \
  -e DATABASE_URL -e AUTH_SECRET \
  -v "$PWD:/work" -w /work/app \
  "mcr.microsoft.com/playwright:v$(node -p "require('./app/node_modules/@playwright/test/package.json').version")-noble" \
  npx playwright test
```

## Authentication in integration tests

Every server action starts with a `requireActionUser()` session check (Issue #120), so [`vitest-setup.ts`](../app/tests/integration/vitest-setup.ts) mocks `@/auth` with a default **authenticated** session — action tests exercise business logic without any sign-in ceremony.

That hook also inserts the matching row into `users`, and since [Issue #87](https://github.com/aellington89/finance-stack/issues/87) both halves are load-bearing: `requireAdminUser()` reads the role from the **database** rather than from the session token, so a mocked session with no backing row is refused by every admin-gated action. If a lookup-table test starts failing with "You do not have permission", that is the gate working rather than the mock being wrong.

To test the unauthenticated path, override the mock for a single call:

```ts
import type { Mock } from "vitest";
import { auth } from "@/auth";

const mockedAuth = auth as unknown as Mock;

it("rejects an unauthenticated call", async () => {
  mockedAuth.mockResolvedValueOnce(null);
  const result = await createAccount(emptyState, formData);
  expect(result.success).toBe(false);
});
```

See [`tests/integration/actions/account-auth.test.ts`](../app/tests/integration/actions/account-auth.test.ts) for the authed + unauthed pair, and [`tests/integration/auth/verify-credentials.test.ts`](../app/tests/integration/auth/verify-credentials.test.ts) for credential verification against the real `users` table (created rows are cleaned up in `afterAll`).

To test a **role**, create the `users` row you want to be and point the mock at it — the role check reads that row, so mocking the token's claim alone proves nothing. Use `mockResolvedValue` rather than `...Once`, because the admin path reads the session twice (the session/rate gate, then the role lookup), and restore the default session in `afterEach`: `fileParallelism: false` means a leaked mock reaches the next file. See [`tests/integration/actions/categories-admin.test.ts`](../app/tests/integration/actions/categories-admin.test.ts), including the stale-token case where the cookie claims `admin` and the row says `user`.

## Rate limiting in tests

`requireActionUser()` also applies a per-user mutation limit (Issue [#182](https://github.com/aellington89/finance-stack/issues/182)), and its counters are **module state that outlives a test file** — the integration project runs `fileParallelism: false`, so every action test in the run shares one process, and the session mock above hands them all the same user id.

`vitest-setup.ts` therefore calls `__resetAllLimits()` in a `beforeEach`. Two things follow:

- **Nothing to do in a normal test.** Counts never carry from one test to the next, so a file driving a few dozen actions cannot poison the file that runs after it.
- **A single test may not exceed the budget** — 120 guarded actions, or 5 failed sign-ins for one username. A test that needs to cross the line should spend the budget by calling the guard directly rather than by running real mutations; see [`tests/integration/actions/account-rate-limit.test.ts`](../app/tests/integration/actions/account-rate-limit.test.ts).

To move past a window instead of resetting it, spy on `Date.now()` rather than reaching for `vi.useFakeTimers()` — the sign-in path does real database I/O and a `scrypt` verification, and faking the whole timer set takes `setImmediate` out from under the `pg` driver. [`tests/integration/auth/login-rate-limit.test.ts`](../app/tests/integration/auth/login-rate-limit.test.ts) shows both.

## Concurrency in integration tests

A race has to be made to happen, not hoped for. [`tests/integration/queries/rebuild-balance-lock.test.ts`](../app/tests/integration/queries/rebuild-balance-lock.test.ts) (Issue [#463](https://github.com/aellington89/finance-stack/issues/463)) runs two `db.transaction()`s at once and orders them with promise gates rather than sleeps:

- one gate says the first transaction has reached the point that matters (it holds the lock, or has rebuilt), and another holds it open;
- `waitForBlockedSessions()` polls `pg_stat_activity` until the second is actually waiting on a lock, and only then is the first released.

Both helpers live in [`tests/integration/blocked-sessions.ts`](../app/tests/integration/blocked-sessions.ts). The category-delete race in `tests/integration/actions/categories.test.ts` (Issue [#542](https://github.com/aellington89/finance-stack/issues/542)) uses them the same way: a budget save holds the category's lock, the delete is seen to block on it, and only then does the save commit.

Nothing depends on a timer being long enough, so the test is as reliable on a slow CI runner as locally. With the rebuild lock removed, its first test reads a balance of 50.00 instead of 150.00, which is the bug it guards. Waits that must time out pass a short `lockTimeout` (200–300 ms) rather than waiting out the 15-second default.

Two real server actions can race the same way. `whileHeld(first, second)` in [`tests/integration/actions/liability-terms.test.ts`](../app/tests/integration/actions/liability-terms.test.ts) holds a `SHARE` lock on `audit_log`, which stops `first` in its audit trigger with its row written but not committed. It starts `second`, releases the lock once both are waiting, and returns both results.

**Race each pair in both orders.** The two orders catch different mistakes. With a rate change first and its account's save second, the test fails when the account's save takes no lock. With the account's save first, it fails when the rate change reads the account's type before locking the account, which stores the rate on an asset. Issue [#607](https://github.com/aellington89/finance-stack/issues/607) missed an order three times: in its spec, in PR #617, and in the tests of PR #616. A lock's test needn't wait for the other action to get its own guard, since a plain `UPDATE` already locks its row.

The rebuild function, `rebuild_account_balance(integer)` (Issue [#394](https://github.com/aellington89/finance-stack/issues/394)), is tested the same way, in that file and in [`tests/integration/queries/rebuild-balance-function.test.ts`](../app/tests/integration/queries/rebuild-balance-function.test.ts), with two differences:

- **Its timeout can't be shortened by the caller.** The function's own `SET lock_timeout` replaces the session's for the call. The timeout test instead runs `ALTER FUNCTION rebuild_account_balance(integer) SET lock_timeout = '200ms'` inside its own transaction, which no other session sees, and always rolls that transaction back, even when the call wrongly succeeds. Otherwise a broken function would leave `Finances_Test` with the short timeout.
- **A call left pending to block must start at once.** A drizzle query is lazy: `db.execute()` runs only when something awaits it, so a bare one stored in a variable never reaches the database, and `waitForBlockedSessions()` times out. Start it from an `async` helper (`callRebuild()`, `callRebuildAll()`).

## The server action validation contract

[`tests/integration/actions/validation-contract.test.ts`](../app/tests/integration/actions/validation-contract.test.ts) is the executable form of the [Issue #179](https://github.com/aellington89/finance-stack/issues/179) checklist. For every mutating server action it asserts that a signed-out call is refused by the session gate, and that an empty payload, and a payload carrying `1.5` / `Infinity` / `2147483648` in each ID field, is rejected with an authored message that contains no driver text.

**It is self-maintaining in both directions**, which is the point: the registry is checked against the action modules' actual exports *and* against the table in [Input validation & error messages](input-validation.md). Adding an action fails the suite until it appears in all three places. A new action module also has to be imported into the test and added to its export check, or the self-check never sees it.

The sharpest assertion is the `console.error` spy. Every rejection must happen *before* the database is reached, so a log line means the action let the payload through to `actionFailure()` and tidied up afterwards — which fails the test even though the returned message looks right.

## Asserting on log output

Structured logging (Issue #129) is tested by spying on `console` and asserting on the **emitted string**, not on a mock of the logger — the acceptance criterion is about what an operator's `jq` actually receives, so a mocked logger would assert nothing about the format:

```ts
const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});

const line = consoleError.mock.calls[0][0] as string;
expect(line).not.toContain("\n");              // one record, one line
expect(JSON.parse(line).action).toBe("createAccount");
```

Redaction is covered at both levels on purpose. [`tests/unit/lib/report.test.ts`](../app/tests/unit/lib/report.test.ts) models the error shapes — a pg `DatabaseError` and drizzle's `DrizzleQueryError` wrapper — while [`tests/integration/actions/logging.test.ts`](../app/tests/integration/actions/logging.test.ts) forces a real foreign-key violation through `createAccount` so those models cannot drift from what the driver actually throws. **If you change `serializeError()`, the integration test is the one that tells you the truth.** See [Observability](observability.md#redaction) for what is stripped and why.
