# 0012. A database view decides which balances count, and formulas live in one TypeScript folder

Date: 2026-12-29 · Status: Accepted · Issue: #711

## Context

Sixteen queries each decided which accounts count toward a balance total. They disagreed about
closed accounts, so the same total could differ between pages, and between two cards on one page
([#643](https://github.com/aellington89/finance-stack/issues/643),
[#711](https://github.com/aellington89/finance-stack/issues/711)). Some formulas sat in pages and
components, and the rest shared a folder with the queries, so it wasn't clear where a figure was
defined. The data is also explored with hand-written SQL, and an exploration page in the app is
planned. SQL can only use a rule that lives in the database. The options were compared in
[#705](https://github.com/aellington89/finance-stack/issues/705).

## Decision

Each part of a financial figure has one place:

1. **Database views** decide which accounts count on which day, and give their balances.
   `v_account_balances_daily` has a row per account for each day it counts, from its first stored
   balance and carried forward to today, with its liquidity class and the flags `is_asset`,
   `is_liability` and `in_net_worth`.
   `v_net_worth_daily` adds it up by day. Both are in migration
   [`0016`](../../app/drizzle/migrations/0016_add_daily_balance_views.sql).
2. **Queries** (`app/lib/queries/`) read rows, add up transactions, and find the budget or rate in
   force on a date. A rule more than one query needs is one shared SQL fragment. Some of these are
   expected to move into the database (below).
3. **Metrics** (`app/lib/metrics/`, which
   [#712](https://github.com/aellington89/finance-stack/issues/712) creates) hold the formulas:
   ratios, rates, percent changes and projections. They never read the database, and unit tests
   cover them.
4. **Screens** choose, format and draw. They don't define a figure.

The two views are a starting point, and more is expected to move into the database over time:

- **A rule about what counts** moves when it's wanted in hand-written SQL or on the exploration
  page, or when something outside the app's TypeScript needs it, such as the importer.
- **A formula** moves when SQL has to filter or sort by it, such as listing the cards over 30%
  utilization. Otherwise it stays in TypeScript, where changing it takes no migration.
- **A rule that moves is still written once.** The app reads it from the database too, and the
  TypeScript copy is deleted in the same change.

Likely next, in this order: spending as expenses minus refunds; which categories are debt payments;
budgets in force; rates and limits in force.

## Consequences

The views landed first, and #711's later pull requests moved the reads to them, a few pages at a
time. A unit test,
[`daily-balance-reads.test.ts`](../../app/tests/unit/lib/queries/daily-balance-reads.test.ts),
fails on a query that goes around them.

- Every page shows the same total for the same day, and so does hand-written SQL.
- Every read of daily balances goes through the view, one account's own history included. Only the
  code that writes `account_balance_history`, and `v_account_balances_current`, read the table. The
  latter shows closed accounts' last balances on purpose.
- The views leave out an account before its opened date and from its closed date on. They don't
  correct a balance, so a change to either date still needs a rebuild (#643).
- Changing what counts takes a migration. Changing a formula doesn't.
- A view's columns can only be added to, at the end. Renaming or removing one means dropping the
  view and granting access again.
- Each new view is added by hand to `02-grants.sql`, `assert-grants.sql` and `verify-db-roles.sh`.
- SQL can't reach a formula that hasn't moved. An exploration page calls the metrics modules for
  those.
- Moving a rule later is a small change only while it's written once, so a second copy is a defect
  to fix, not a shortcut.

## Alternatives considered

- **TypeScript only.** It fixes the app's disagreements just as well without a migration, but SQL
  exploration would have to repeat the rule. It's the better choice if exploration never uses SQL.
- **Everything in PostgreSQL.** SQL could reach every figure, but it rewrites tested code and turns
  every formula change into a migration.
- **An HTTP API.** Nothing outside the app needs one, and the exploration page is inside it.
