# 0009. A monthly total is its own dated table, and budgets fit inside it under one lock

Date: 2026-12-10 · Status: Accepted · Issue: #554

## Context

[Issue #554](https://github.com/aellington89/finance-stack/issues/554) adds a monthly total that
category budgets must fit inside. Category budgets are dated changes in `budget_caps`, keyed by
category ([ADR 0008](0008-budget-caps-are-dated-changes-that-carry-forward.md)), and the total has
to keep its own history the same way. Two things need deciding: where the total is stored, and how
a save knows the other budgets' figures are settled. Each category save locks only its own
category row (`app/lib/actions/budget.ts`, `saveChange()`), so two saves to different categories
could each fit and together go over. A yearly budget also has to be put in monthly terms before it
can be compared with the total (the research note on #554).

## Decision

- **A `budget_totals` table** holds the total's changes: `starts_on` (a month's first day,
  `UNIQUE`) and an `amount`, `NULL` for a stop. The total in force on a date is the latest row on
  or before it, read only through `totalInForceOn(date)` in `app/lib/queries/budgets.ts`. Every
  change starts this month, and an undo deletes this month's row, as ADR 0008 has for caps.
- **A budget's monthly share** is its cap, or a yearly cap divided by 12 and rounded up to the
  cent. **Allocated** is the sum of the shares of the caps in force. Each is written once
  (`monthlyShare()`, `allocatedOn()`) and read by every check and figure.
- **One lock.** Every category budget save and every total save takes
  `pg_advisory_xact_lock(554001, 0)` before anything else in its transaction, then reads allocated
  and the total. A category save is refused when it raises allocated past the total in force; a
  total save when it sets the total below allocated and lower than it was.

## Consequences

- `budget_caps` and its readers are unchanged, and a category's budget is still its category's.
- Budget saves run one at a time, app-wide. They're rare and take milliseconds, so the cost is
  nil, but anything new that changes allocated or the total must take the same lock first.
- A rollback to a version without the checks can leave allocated over the total. The "no worse"
  rule lets the user recover by lowering budgets or raising the total.
- Twelve yearly shares can exceed the cap by up to 11¢ a year, so the total always covers it.

## Alternatives considered

- **Rows in `budget_caps` with no category:** one table, but `transaction_category_id` becomes
  nullable, `capsInForceOn()` returns a row every caller must drop, the period check must allow a
  period the total can't have, and `getEarliestBudgetMonth()` (since #555,
  `getEarliestBudgetMonths()`'s `categories`) starts counting it.
- **`SERIALIZABLE` transactions:** no explicit lock, but every budget action would need a retry
  loop for serialization failures.
- **`LOCK TABLE budget_totals IN SHARE ROW EXCLUSIVE MODE`:** works, but ties a category save to
  the total's table for a reason the code can't show.
- **Row locks on each category:** can't stop two saves to different categories.
- **A yearly cap counted whole, exactly, or not at all:** see the research note on #554.
