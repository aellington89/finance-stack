# 0008. Budget caps are dated changes that carry forward

Date: 2026-12-05 · Status: Accepted · Issue: #542

## Context

[Issue #136](https://github.com/aellington89/finance-stack/issues/136) adds spending caps per
transaction category, monthly or yearly. Two needs pull against each other: a cap should carry
forward with no setup each month, and an earlier month should still be judged against the cap it
had then, not today's. Transaction categories are a flat, user-managed list
(`transaction_categories`, `app/drizzle/schema.ts:101-118`), and the app's "today" is Postgres's
`CURRENT_DATE` ([ADR 0007](0007-recurring-transactions-run-in-process-on-postgres-today.md)).

## Decision

- **A `budget_caps` row is a change, not a budget.** It holds a category, the month the change
  starts (`starts_on`, always the first of a month), and either a `period` (`month` or `year`)
  and a positive `amount`, or neither, which means "no budget from this month". `UNIQUE
  (transaction_category_id, starts_on)`.
- **The cap in force** for a category on a date is its row with the latest `starts_on` on or
  before that date; none, or a row with no amount, means no budget. One SQL fragment,
  `capsInForceOn(date)` in `app/lib/queries/budgets.ts`, is the only place that rule is written.
- **A period is judged by the cap in force on its last day**, or today's for the current period.
  So a cap edited mid-month applies to that whole month, and a yearly cap set in July judges the
  whole year.
- **Every change starts this month.** Adding, editing and stopping a budget write the row for
  the month containing `CURRENT_DATE`, replacing any change already made this month. If the
  result matches what was in force at the end of last month, this month's row is deleted
  instead, so undoing an edit, or stopping a budget added this month, leaves no history. Rows
  for earlier months are never written by the app.
- A budget's identity is its category: there's no budget id, and the actions take the category.
- **Deleting a category** is refused while it has a budget in force. Once its budget is stopped,
  the delete cascades to its `budget_caps` rows (`ON DELETE CASCADE`); a category can only be
  deleted when no transaction uses it, so that history judged nothing but $0 months. The audit
  trigger records each cascaded row.

## Consequences

- Budgets are set up once and carry forward; nothing runs monthly, and no row is written for a
  month in which nothing changed.
- Any past month can be judged against the cap it had, from the table alone, which is what #136's
  look-back sub-issue reads.
- Overlapping caps can't happen: an end is derived from the next row's start, so no exclusion
  constraint (and no `btree_gist` extension) is needed.
- Every read of "the budgets" goes through `capsInForceOn()`, never through `budget_caps` rows
  directly; the list on the Budget tab is the caps in force today.
- A cap can't be backdated or scheduled for a later month. Judging months from before a budget
  existed would need that, as a new decision.
- The audit log keeps every change too, but it isn't the history: the table is.

## Alternatives considered

- **A standing cap per category, edited in place** (this ADR's first draft): simplest, but an
  edit rewrites how every earlier month did, so past months can't be tracked.
- **A row per category per month:** keeps each month's cap, but budgets must be entered or
  copied every month, or a scheduler must copy them, writing a row a month forever.
- **Rows with `starts_on` and `ends_on`:** the same history, but each change edits two rows, and
  keeping them from overlapping needs an exclusion constraint over `btree_gist`, the first
  extension the stack would install (no migration or init script creates one today).
- **A "Starting" month chosen in the dialog:** would allow backdating and scheduling, but adds
  validation and a question to every edit. Changes apply from the current month instead,
  decided on #136 on 2026-12-05.
