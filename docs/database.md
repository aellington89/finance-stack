# Database

Covers the schema, views, balance-history table, first-launch initialization, the service roles and their privileges, and the test database.

## Schema

| Table | Description |
|---|---|
| `accounts` | All financial accounts (checking, savings, credit cards, loans, etc.) |
| `account_type_categories` | Top-level account categories (e.g. Current Asset, Current Liability) |
| `account_types` | Specific account types (e.g. Checking, Mortgage, Credit Card) |
| `transactions` | Individual financial transactions. `duplicated_from_transaction_id` names the row a copy was made from with **Duplicate**, and is `NULL` otherwise. It deliberately has no FK, so the link outlives the source; see [Audit log](audit-log.md#reading-the-log). `recurring_transaction_id` and `recurring_occurrence_date` name the recurring template that added the row and the date it was scheduled for, and are both `NULL` on rows entered by hand. A `UNIQUE` on the pair lets a template add each date only once, and like the copy link it has no FK; see [Recurring transactions](#recurring-transactions) |
| `transaction_categories` | Expense/income categories (e.g. Groceries, Salary, Rent) |
| `transaction_types` | Transaction classifications (e.g. Expense, Income, Internal Transfer) |
| `account_balance_history` | Daily cumulative balance snapshots per account |
| `users` | Sign-in accounts (see [Authentication](auth.md)) |
| `audit_log` | Who changed what, with before/after row state. Written **only** by a database trigger, never by the app — see [Audit log](audit-log.md) |
| `import_log` | One row per file the importer has attempted, with its sha256 and outcome. Append-only; drives import idempotency and quarantine — see [Importer](importer.md#idempotency) |
| `balance_transfers` | One row per balance transfer on a liability card: the promo's end date and APR, a link to the transfer's posting, and an optional link to its fee. Everything else is read from the posting — see [Balance transfers](#balance-transfers) |
| `recurring_transactions` | One row per recurring transaction template (Issue #135) — rent, pay, a subscription: the six fields every transaction it adds will carry, a cadence with an "every N" interval, and the next date it's due. Deleting an account, category or type that a template uses is refused — see [Recurring transactions](#recurring-transactions) |
| `budget_caps` | One row per change to a category's budget (Issue #542): the month it starts, and a period (`month` or `year`) with a cap, or neither to stop the budget. The cap in force on a date is the category's latest change on or before it — see [Budgets](#budgets) |
| `budget_totals` | One row per change to the monthly total that category budgets fit inside (Issue #554): the month it starts, and an amount, or none to stop the total. The total in force on a date is the latest change on or before it — see [The monthly total](#the-monthly-total) |
| `account_terms` | One row per change to a liability account's APR and credit limit (Issue #597): the date it took effect, and either value, both, or neither, where an empty value means not set from that date. The terms in force on a date are the account's latest change on or before it — see [Liability terms](#liability-terms) |

## Views

| View | Description |
|---|---|
| `v_transactions_full` | Fully joined transaction view with account names, types, categories, and related account info |
| `v_account_balances_current` | Current balance per account with full classification hierarchy (type, category) |
| `v_daily_totals` | Daily transaction totals grouped by transaction type (for income/expense line charts) |
| `v_audit_log` | The audit trail, flattened for reading. The only audit object the BI role can reach |
| `v_account_balances_daily` | Each account's balance on each day it counts, from its first stored balance, with its type, category, liquidity class, and what it counts toward |
| `v_net_worth_daily` | Total assets, total liabilities and net worth for each day |

### Daily balances

Decision record: [0012](decisions/0012-a-database-view-decides-which-balances-count.md), why a view decides which accounts count.

`v_account_balances_daily` holds the rule for which accounts count toward a balance total (Issue #711), so SQL written by hand can use it:

- **An account counts from its opened date through the day before its closed date.** Rows that `account_balance_history` still holds outside those dates are left out, so a closed date, or a later opened date, takes effect as soon as it's saved. The views choose the days and never correct a balance, so after a change to either date the balances can still be wrong, or days missing, until the account is rebuilt (Issue #643). The [full rebuild](#balance-history) repairs every account.
- **Rows start at the account's first stored balance,** normally on the date of its first transaction, even when its opened date is earlier. A rebuild doesn't add the days before the first transaction. Totals are unaffected, but an average over an account's rows, or a count of them, leaves those days out.
- **A day after the last stored row, up to today, has that row's balance.** An account with no stored row has no rows here.
- **`is_asset`** is categories 1 to 4, **`is_liability`** is categories 5 and 6, and **`in_net_worth`** is every category except Restricted Asset. A category a user adds counts in net worth and in neither total.
- **`liquidity_class`** is the account's own, or else its type's.

`v_net_worth_daily` adds those rows up by day. A day on which no account has a row there has none here.

## Balance history

Decision records: [0006](decisions/0006-balance-rebuilds-lock-each-account-in-id-order.md), why rebuilds lock each account, in id order; [0010](decisions/0010-balance-history-is-rebuilt-by-one-definer-function.md), why every rebuild goes through one database function.

`account_balance_history` stores daily cumulative balances for each account, filling in days with no transactions with a zero daily change.

Every balance the app shows comes from this table, through a view: `v_account_balances_current` on the **Accounts** page, and the [daily views](#daily-balances) everywhere else. What keeps it current depends on how a transaction arrived:

- **Through the app**, it is kept current as you go. Each create, edit or delete rebuilds the history of the accounts it touched (`rebuildAccountBalance`, in [`rebuild-balance.ts`](../app/lib/queries/rebuild-balance.ts)), through the database function `rebuild_account_balance()`. It replaces the account's rows with the ones its transactions derive, from its earliest transaction to today, on the days the account was open, so an account with no transactions has none. Rebuilds of one account take turns: each takes a per-account advisory lock first, and a write that touches several accounts takes them in ascending id order (`rebuildAccountBalances`), so two saves can't deadlock. Without it, two saves to one account at the same moment could each sum from their own snapshot, and the later one would overwrite the other's totals (Issue #463). A rebuild that waits more than 15 seconds for the lock fails with SQLSTATE 55P03, is reported, and keeps nothing. Loading any dashboard page stores a row for each day up to today for every open account (`ensureTodayBalances`), and so does each dashboard page that shows balances, before it reads them. The daily views carry a stored balance forward without it, but an account with none isn't in them until this writes its first $0.00 row. A page can't rely on the dashboard layout for that: Next renders a layout in parallel with its page, and switching tabs doesn't render the layout at all (Issue #408).
- **Through the importer**, it is kept current with each file (Issue #394). Before a file's transaction commits, the importer rebuilds every account its new rows name, as `account_id` or `related_account_id`, in ascending id order, through the same function. Its role can't write this table (see the [grant matrix](#roles--privileges)); it holds `EXECUTE` on the function, which recomputes from `transactions` with its owner's rights. A rebuild that waits out the 15-second lock skips the file until the next poll ([When a file fails](importer.md#when-a-file-fails)).

The full rebuild repairs every account at once:

```bash
docker compose --profile init run --rm init-script
```

Run it any time balances look wrong. It calls the procedure `rebuild_all_account_balances()`, which rebuilds one account at a time, in ascending id order, through the same function the app's saves call. Each account takes its rebuild lock and commits before the next, so a save made during the run waits at most for that one account's rebuild, and still counts in its balance (Issue #465). It is idempotent, safe to run while the app is up, and safe to run as often as you like. It stays behind the `init` profile and is not run automatically; don't add `init` to `COMPOSE_PROFILES`, or it reruns on every `up` (see [Services and profiles](deployment.md#services-and-profiles)).

The `Finances_Test` database has its balance history built automatically as part of the first-launch seed (see below).

**Reading a balance.** Read a view, not this table: `v_account_balances_current` for each account's latest balance, closed accounts included, and [`v_account_balances_daily`](#daily-balances) for a balance on a day, or any total. A test fails when a query in the app reads the table instead ([`daily-balance-reads.test.ts`](../app/tests/unit/lib/queries/daily-balance-reads.test.ts)). In SQL that has to find an account's latest row itself, use a `LATERAL` probe of `idx_abh_account_date`, as both views do. Don't filter on `balance_date = (SELECT MAX(balance_date) … WHERE account_id = abh.account_id)`. It returns the same rows, but Postgres evaluates it once per history row, so its cost grows every day: on a production-sized dataset it was 25–72 ms per query, against ~0.1 ms (Issue #126).

## Balance transfers

A card carrying a promotional balance (0%, or a reduced rate such as 3.99%) is a different kind of debt from one revolving at its standard APR. The question it raises is whether it will be cleared before the promo ends (Issue #417). `balance_transfers` records that, as dated rows rather than as an account type: a type is user data that code can't read meaning from, and a promo ends while a type doesn't.

**The row is an annotation on the ledger, not a second ledger.** Both legs of the transfer and its fee stay ordinary `transactions`, recorded exactly as before. The row adds only what the ledger can't know:

| Column | Holds |
|---|---|
| `transfer_transaction_id` | The transfer's leg on the receiving card: `account_id` is the card, the amount is negative, and `related_account_id` is the source card (`NULL` when the source isn't tracked). `NOT NULL UNIQUE`, `ON DELETE RESTRICT` |
| `fee_transaction_id` | The fee as it posted, an ordinary Expense on the same card. `NULL` when there was no separate fee. `UNIQUE`, `ON DELETE SET NULL` |
| `promo_end_date` | The first day the promo no longer applies |
| `promo_apr` | `numeric(6,3)`, 0–100 |

The card, the amount, the source and the start date are **read from the posting at query time**. Correct the posting and the transfer follows. Each read also re-checks the posting: one moved to an asset account, or edited into a credit, drops out rather than being misreported. A fee counts only while it sits on the same card as its posting.

**Active on `[posting date, promo_end_date)`.** The posting's own day counts and the end day doesn't. A card is promotional while one of its transfers is active, and it reverts to revolving the day the promo ends, worked out from dates rather than stored. The rule is written once in SQL, as `promoActiveOn()` in [`_aggregates.ts`](../app/lib/queries/_aggregates.ts). Its one copy, `debtByApr()` in [`debt-metrics.ts`](../app/lib/metrics/debt-metrics.ts), asks only whether a promo has ended, on the as-of date or a later one (Issue #598). The Liabilities drilldown's Balance Transfers card, its debt-mix split, its performance-table badge and the debt cost (`getDebtCost()`, below) all read the one query that composes it, `getActiveTransferBalances()` in [`balance-transfers.ts`](../app/lib/queries/balance-transfers.ts). It is cached per request, so the four can't disagree.

**Deleting.** A linked posting can't be deleted. `deleteTransaction()` refuses with "Remove the transfer first", and the `RESTRICT` key backs that up for any other writer (SQLSTATE 23001). Deleting a linked fee unlinks it. The transfer survives with no fee, and the `SET NULL` update is audited like any other change. Deleting the transfer itself, from the account's edit page, removes only the terms.

**What's left on each transfer** (Issue #427). A card's balance history says how much the card owes, not which promo it's owed on, so `splitCardBalance()` in [`balance-transfer-payoff.ts`](../app/lib/metrics/balance-transfer-payoff.ts) works that out. It replays the card's daily balances from its earliest active posting to the as-of date:

- A transfer's balance starts at its posting amount, on the posting date. Its linked fee joins it on the fee's own date, since issuers add the fee to the transfer's balance.
- Debt beyond the transfers' balances is non-promo debt. That covers purchases, interest, an older balance, and the leftover of a promo that has already ended.
- When the card's debt falls below the transfers' total, the difference comes off the transfers, soonest-ending first, with ties broken by id. Payments therefore clear non-promo debt first, the way the CARD Act sends payments above the minimum to the highest-APR balance. After that they clear the promos in the order that leaves the least to revert.
- New charges never add to a transfer's balance. That includes interest charged at a promo rate above 0%.

It has to be a replay. Suppose a card carries an older, longer promo that has been partly paid down, and then takes a new, shorter one. A split of today's balance alone would read the new promo as paid off on the day it posts. In the replay, the debt rises by the new posting's full amount that day, so nothing comes off it.

A promo that ended before the as-of date needs no tracking. It ends before every active one, so its leftover is paid ahead of all of them either way, exactly like non-promo debt. That is why the replay can start at the earliest *active* posting. The arithmetic is in whole cents, so float noise can't leave a cent on a paid-off transfer.

Five places read the split, the first four on the drilldown:

- **The Balance Transfers card** has one row per active transfer. A card's rows sit together, soonest-ending first.
- **The debt-mix split's "balance transfer" half** is what's left on active transfers. Purchases and other non-promo debt on the card count as "revolving". A type whose active transfers are all paid off doesn't split.
- **The performance-table badge** names the earliest-ending active transfer that still has a balance. A card whose active transfers are all paid off gets none.
- **The debt cost** counts what's left on each active transfer at its promo APR ([Liability terms](#liability-terms)).
- **The account edit page** shows what's left on each active transfer, or "Paid off".

**The payoff math** lives in [`balance-transfer-payoff.ts`](../app/lib/metrics/balance-transfer-payoff.ts), with every boundary unit-tested:

- **Owed** is what's left on the transfer.
- **Needed / mo** is the payment that clears the transfer by its own end date, counting everything paid ahead of it: the card's non-promo debt and its earlier-ending transfers. For a card with no APR in force on the as-of date ([Liability terms](#liability-terms)), all of that is charged this promo's APR: at 0% the total is divided by the months left, and above 0 it is the amortized payment. For a card with one, each balance is charged its own rate (Issue #599): non-promo debt at the card's APR, and each transfer at its promo APR until that promo ends, then at the card's. `paymentToClear()` finds the payment by running the card forward month by month, with each month's interest joining the non-promo debt. That includes interest on the card's later transfers, which is paid first too. A card's actual requirement is the largest of its rows. For a card with one transfer and no other debt, this is the balance ÷ months at 0%, as it was before #427, with or without an APR.
- **Pace** is the card's net balance change per month (window days ÷ 30.44), shown on each of its rows. It is measured over two windows:
  - the trailing 3 months;
  - the selected range.

  Both are taken from balance history, so new purchases count against them. Both leave out the card's transfer postings and fees, and both show "—" for a window under 30 days.
- **What the card pays now** is the 3-month pace plus interest, since the pace is net of it. With an APR in force, that is the interest recorded on the card in the same window, per month: the rows in a category with the `debt_interest_accrued` role, less any that is a transfer's own posting or fee. The card shows it under the pace, as "+ $24.82 interest paid". Interest that nets to zero or a credit adds nothing. With no APR, it is a month's interest at the promo APR on what has to be paid by the transfer's end date.
- **Left at expiry** is the part of this transfer that would revert if the card keeps paying what it pays now, once what's ahead of it is paid. It is never more than what's owed on the transfer: when the card's debt is growing, the excess is new non-promo debt, not promo balance.
- **Status**, first match wins:
  1. "Paid off": nothing is left on the transfer. It keeps its row until its promo ends, with "—" for Needed, pace and projection.
  2. "Expires in N days": within 90 days of its end date.
  3. "Too new to project".
  4. "Behind" or "On track", from whether what the card pays now covers Needed / mo.

**Known limitations.**

- The split models how an issuer allocates payments. It isn't the issuer's own figures. Issuers send the minimum payment to the lowest-APR balance, and they may split payments between equal-APR promos differently. Where a statement shows per-promo balances, those are authoritative.
- The replay starts on the first day the card counts ([Daily balances](#daily-balances)). If its opened date is after a transfer's posting, payments made before that date come off the soonest-ending transfer, whichever one they paid. Keep a card's opened date on or before its first transaction (Issue #711).
- Non-promo debt is projected at the promo APR when the card's own APR isn't recorded. When it is, all of that debt is charged it, so Needed / mo is a little high for a card whose purchases carry no interest in their grace period. Status isn't flattered, since only recorded interest is added to the pace (Issue #599).
- Above 0%, interest is approximated at the nominal monthly rate (APR ÷ 12). It is not daily compounding. The interest postings in the ledger count only in what the card pays now, and only with an APR in force.

## Recurring transactions

Decision record: [0007](decisions/0007-recurring-transactions-run-in-process-on-postgres-today.md), why the scheduler runs in-process, on Postgres's today.

Rent, pay, subscriptions and bills repeat on a schedule (Issue #135). A `recurring_transactions` row is a **template**: the six fields every transaction it creates will carry (description, signed amount, account, related account, type, category), plus when it repeats. Each due date becomes an ordinary `transactions` row, so everything that reads the ledger (balances, the drilldowns, Metabase) sees it with no change. The app runs due templates hourly, and saving one adds whatever is already due. Templates are managed on **Transactions → Recurring**, which lists each one with its schedule, next date and status, and adds, edits and deletes them in a dialog that previews the next three dates and how many a save adds at once. Its "today" is Postgres's, read when the page loads and moved on when a dialog opens after that day has ended, so the preview counts what the save will.

**The schedule** is a cadence (`daily`, `weekly`, `monthly`, `yearly`) and an "every N" interval of 1–99: biweekly pay is every 2 weeks, a quarterly bill every 3 months. Complex cadences such as "last business day" are out of scope.

| Column | Holds |
|---|---|
| `anchor_date` | Occurrence 0 of the current schedule |
| `next_run_date` | The next occurrence not yet created. Always an occurrence of the anchor |
| `end_date` | The last date an occurrence may fall on, inclusive. `NULL` for no end |
| `is_active` | `false` while paused |

**Every date is computed from the anchor, never from the previous one.** A monthly template anchored on Jan 31 goes Jan 31 → Feb 28 → **Mar 31**; a yearly Feb 29 is Feb 28 in common years. Stepping from the previous date would drift to the 28th for good. The math is [`lib/recurring/schedule.ts`](../app/lib/recurring/schedule.ts), pure and in UTC, and an integration test holds it equal to Postgres's `anchor + make_interval(months => k)`. Editing a template's cadence, interval or next date starts a new schedule: the anchor moves to the new next date. Editing anything else keeps the anchor, so a monthly 31st still comes back to the 31st. The edit form also posts the next date it opened with, so a next date left as it was counts as unchanged even when the scheduler has moved it on since.

**When rows are created.** A template is due when `next_run_date <= CURRENT_DATE`, and its rows are created **on or after their date, never ahead of it**. `rebuildAccountBalance()` stops at `CURRENT_DATE`, so a future-dated row wouldn't reach balances when its day came. [`lib/recurring/materialize.ts`](../app/lib/recurring/materialize.ts) creates them, and rebuilds the balances they touch in the same transaction. `runDueTemplates()` takes every due template, each in its own transaction attributed to `recurring-schedule`, and `materializeTemplate()` takes one, inside a caller's transaction. **A save** is that caller: creating or editing a template adds whatever is already due in the same transaction, attributed to the person saving, so a template saved with today's date doesn't wait up to an hour.

**The scheduler** is a timer inside `finance-app` ([`lib/recurring/scheduler.ts`](../app/lib/recurring/scheduler.ts), started by `register()` in `instrumentation.ts`). It calls `runDueTemplates()` about 30 seconds after the app starts, then every hour, so a new day is picked up within the hour. There is no cron container, secret or URL. It runs while `finance-app` runs, and `restart: unless-stopped` keeps that true. Runs never overlap: an hour that comes round while the last run is still going is skipped, with a warning. `RECURRING_SCHEDULER=off` turns it off; only the E2E suite sets it ([Testing](testing.md)).

**Each occurrence exactly once.** Each template is locked `FOR UPDATE` with the due test repeated, so a second runner finds it no longer due. Beneath that, `transactions` carries `recurring_transaction_id` and `recurring_occurrence_date`, the template and the date the row was scheduled for, under a `UNIQUE`. A duplicate insert of the same occurrence is a no-op whoever attempts it. Both are `NULL` on rows entered by hand, and NULLs never conflict. The occurrence date is kept apart from `transaction_date`, so editing a created row (rent that cleared on the 2nd) doesn't move its key. A run waits at most 15 seconds for any lock; a template still locked after that fails for this run, is reported, and is picked up by the next one.

**Missed dates are backfilled.** If the app was down, or a template's next date is in the past, each missed occurrence is created once, on its own date. A run creates at most 400 per template, more than a year of a daily schedule; a template still behind stays due, and the next run carries on from there. A save refuses a next date more than a year back ("Next date can't be more than a year in the past."), or before the account opened, so a mistyped year can't add hundreds of rows. A paused template is the exception: **resuming skips the dates it was paused for**, unless the same save sets a new next date, which is then backfilled.

**Ends.** No occurrence is created after `end_date`. Once its next date is past its end date the template is *Ended* on the list, whether it's paused or not. It is no longer due, so a run neither creates nor locks it. It can still be edited, and moving its end date later resumes it from its next date, unless that is more than a year back: then the save is refused, and a new next date starts a new schedule.

**Closed accounts.** A template creates nothing on or after its account's `closed_date`, since balance history stops there. When a run reaches that date it creates what came before and pauses the template: `is_active` becomes `false` and `next_run_date` the first date it didn't create. The pause is logged and audited as `recurring-schedule`, and the list shows *Paused — account closed*. Until then, which can be a whole cadence away, an active template on an account with a close date shows *Account closed*: it still creates the dates before the close. A save refuses an active template on a closed account; a paused one may stay there.

**Transfers are two templates**, one per account, exactly as a transfer is two transactions: a balance only sums its own account's rows.

**Deleting.** Deleting a template removes only the template. The rows it created are ordinary transactions and stay, still carrying its id. The link has no foreign key, for the reason `duplicated_from_transaction_id` has none: "created by template #4" stays true after #4 is deleted. Deleting one of those rows doesn't bring it back, because `next_run_date` has already moved past it; that is how to skip one occurrence. Deleting an account, category or type that a template uses is refused with a message, and the template's `RESTRICT` keys back that up (SQLSTATE 23001).

**"Today" is Postgres's `CURRENT_DATE`**, the same "today" every balance uses, so the two never disagree. Postgres runs in UTC (`Etc/UTC` in the stock image), so that date turns over at 6 or 7 pm Chicago time, and a bill dated the 1st appears on the evening of the 31st. This is app-wide, not particular to recurring transactions.

**Finding a template's rows:** `SELECT * FROM transactions WHERE recurring_transaction_id = 4 ORDER BY recurring_occurrence_date;`. To see what the scheduler did, read `v_audit_log WHERE actor_label = 'recurring-schedule'` (see [Audit log](audit-log.md#how-the-actor-gets-recorded)), or the `recurring schedule ran` log lines (see [Observability](observability.md#why-several-capture-points-rather-than-one)).

**If rows stop appearing,** check that `finance-app` is running and that its log says `recurring scheduler started`, then a `recurring schedule ran` line every hour, then look for reported errors. A template that fails is reported as `recurring-schedule failed`, with its `recurring_transaction_id`, and the others still run. Then look for templates that are paused, ended, or on a closed account. One whose `next_run_date` was edited by hand to a date that isn't an occurrence of its anchor fails every run and stays due, until its next date is set back to an occurrence.

## Budgets

Decision record: [0008](decisions/0008-budget-caps-are-dated-changes-that-carry-forward.md), why a cap is kept as dated changes.

A budget is a spending cap on one transaction category, per month or per year (Issue #542). It carries forward with no setup each month, and an earlier month keeps the cap it had. So `budget_caps` doesn't hold budgets: it holds **changes** to them, each with the month it starts. A row sets a `period` (`month` or `year`) and a positive `amount`, or sets neither, which stops the budget from that month on. The budget actions in [`lib/actions/budget.ts`](../app/lib/actions/budget.ts) write it, called from the **Personal Accounting → Budget** tab ([Using the app](using-the-app.md#set-a-budget)).

| Column | Holds |
|---|---|
| `transaction_category_id` | The category. A budget has no id of its own: its identity is its category |
| `starts_on` | The first of the month the change applies from (`budget_caps_starts_on_month`) |
| `period` | `month` or `year`, or `NULL` with `amount` for a stop (`budget_caps_stop_pair`) |
| `amount` | The cap, greater than zero (`budget_caps_amount_positive`), or `NULL` for a stop |

**The cap in force** on a date is the category's row with the latest `starts_on` on or before it. None, or a stop, means no budget. A `UNIQUE (transaction_category_id, starts_on)` allows one change per category per month, so a category has at most one cap in force. The rule is written once, as `capsInForceOn()` in [`lib/queries/budgets.ts`](../app/lib/queries/budgets.ts), and every read of "the budgets" goes through it. A month or a year is judged by the cap in force on its last day, or today's for the current one.

**Every change starts this month.** Adding, editing and stopping a budget write the row for the month that holds `CURRENT_DATE` (Postgres's "today", so the month turns at UTC midnight), replacing any change already made this month. When the result equals the cap in force at the end of last month, this month's row is deleted instead, so undoing an edit, or stopping a budget added this month, leaves no history. An edit that changes nothing writes nothing, not even an audit row. A save posted from a page loaded last month is refused with "The month has changed" rather than written into this one. The app never writes a row for an earlier or later month.

**Deleting a category** with a budget in force is refused: "Cannot delete: this category has a budget. Stop the budget first." The check runs inside the delete's transaction, after locking the category row, so a budget saved at the same moment can't be cascaded away. Once its budget is stopped, the delete cascades to its `budget_caps` rows (`ON DELETE CASCADE`): a category used by any transaction can't be deleted at all, so that history only ever judged $0 months. Every row written or deleted, a cascaded one included, is in the [audit log](audit-log.md#what-is-covered).

**The budgets in force today, in SQL** (Metabase's `finance_bi` can read the table):

```sql
SELECT tc.transaction_category, c.period, c.amount, c.starts_on AS since
FROM (
    SELECT DISTINCT ON (transaction_category_id)
           transaction_category_id, starts_on, period, amount
    FROM budget_caps
    WHERE starts_on <= CURRENT_DATE
    ORDER BY transaction_category_id DESC, starts_on DESC
) c
JOIN transaction_categories tc USING (transaction_category_id)
WHERE c.amount IS NOT NULL
ORDER BY tc.transaction_category;
```

For another month, replace `CURRENT_DATE` with that month's last day.

**Spending against a cap** (Issue #543) is the category's **Expense** transactions minus its **Refund** transactions, each taken as a magnitude as the Expenses KPI takes them, dated in the budget's current period: the calendar month holding the date for a monthly budget, the calendar year for a yearly one. The whole period counts, so a transaction already entered for a later day in it does too. No other type counts. Refunds are subtracted, so the total is negative when they exceed spending. The period is judged by the cap in force on the date, so a cap edited this month judges the whole month, and a yearly cap edited or added this year judges the whole year, January included. `netSpending()` in [`lib/queries/budgets.ts`](../app/lib/queries/budgets.ts) writes the rule once, `inBudgetWindow()` writes the period's dates, and `budgetProgressOn()` reads both for each cap; Refund became a seed reference (`REFUND_TYPE`) for it, so `/api/health/seed-data` reports a renamed Refund type as drift. The **Budget** tab shows it against each cap ([Using the app](using-the-app.md#see-spending-against-your-budgets)).

```sql
SELECT tc.transaction_category, b.period, b.amount AS cap,
       COALESCE(SUM(CASE t.transaction_type_id
                      WHEN 2 THEN ABS(t.amount)    -- Expense
                      WHEN 3 THEN -ABS(t.amount)   -- Refund
                    END), 0) AS actual
FROM (
    SELECT DISTINCT ON (transaction_category_id)
           transaction_category_id, starts_on, period, amount
    FROM budget_caps
    WHERE starts_on <= CURRENT_DATE
    ORDER BY transaction_category_id DESC, starts_on DESC
) b
JOIN transaction_categories tc USING (transaction_category_id)
LEFT JOIN transactions t
  ON t.transaction_category_id = b.transaction_category_id
 AND t.transaction_type_id IN (2, 3)
 AND t.transaction_date >= date_trunc(b.period, CURRENT_DATE::timestamp)::date
 AND t.transaction_date <  (date_trunc(b.period, CURRENT_DATE::timestamp) + ('1 ' || b.period)::interval)::date
WHERE b.amount IS NOT NULL
GROUP BY b.transaction_category_id, tc.transaction_category, b.period, b.amount
ORDER BY tc.transaction_category;
```

**An earlier month** (Issue #544) is a view of how it stood at its end, not a judgment of its year. Each budget is the one in force in that month, so a cap added, edited or stopped later doesn't change how the month reads, and a yearly cap set later in the year isn't in it. A monthly budget is judged on the month's spending, and a yearly one on its year to date: January 1 through the month's last day, so a past December shows its whole year. `getBudgetProgressThrough()` reads it, passing `budgetProgressOn()` the month's first day and, as an exclusive end, the next month's. In the SQL above, replace each `CURRENT_DATE` with the month's last day and add `AND t.transaction_date <= '<that day>'` to the join. The Budget tab can page back to the month of the earliest change in `budget_caps` or `budget_totals` (`getEarliestBudgetMonths()`'s `any`), and no further: months before a budget or a total existed aren't judged. **Current budgets** says earlier months kept their budgets only when `budget_caps` has a change (its `categories`), since a total alone isn't a category budget, and the month-by-month chart starts no earlier than that change ([ADR 0008](decisions/0008-budget-caps-are-dated-changes-that-carry-forward.md)).

**Month by month** (Issue #560), `getBudgetMonths()` reads a span of months in one query: a row for each month and each category with a budget in force in it, with the figures `getBudgetProgressThrough()` gives for that month. So a monthly budget has each month's own spending, and a yearly one its year to date, which starts over each January. When a cap changes, each month keeps the one it had, and a budget that switches between monthly and yearly keeps each month on its own period. A month with no budget in force has no row. The **Budget** tab's **Month by month** card charts it ([Using the app](using-the-app.md#see-a-budget-month-by-month)).

### The monthly total

Decision record: [0009](decisions/0009-a-monthly-total-is-its-own-dated-table-and-budgets-fit-inside-it-under-one-lock.md), why the total has its own table.

The monthly total is the amount available to budget each month, and category budgets must fit inside it (Issue #554). It's kept as a cap is: `budget_totals` holds **changes** to it, each with the month it starts, so it carries forward until it's changed and an earlier month keeps the total it had. It has no period, since the total is monthly, and no category. It's set, edited and stopped on the **Personal Accounting → Budget** tab ([Using the app](using-the-app.md#set-a-monthly-total)).

| Column | Holds |
|---|---|
| `starts_on` | The first of the month the change applies from (`budget_totals_starts_on_month`), one change per month (`budget_totals_starts_on_key`) |
| `amount` | The total, greater than zero (`budget_totals_amount_positive`), or `NULL` for a stop |

**The total in force** on a date is the row with the latest `starts_on` on or before it. None, or a stop, means no total. The rule is written once, as `totalInForceOn()` in [`lib/queries/budgets.ts`](../app/lib/queries/budgets.ts).

**A budget's monthly share** is what it takes from the total: a monthly budget's cap, or a yearly budget's cap divided by 12 and rounded up to the cent, so twelve months of the total always cover it. A $1,000.00 yearly budget counts $83.34. **Allocated** is the sum of the shares of the budgets in force, and **available** is the total minus allocated, negative when the budgets add up to more. Each is written once (`monthlyShare()` and `allocatedOn()`), and `getBudgetTotal()` reads all three in one query.

**Saving the total** works as saving a cap does: the actions in [`lib/actions/budget.ts`](../app/lib/actions/budget.ts) set, edit and stop it from the month holding `CURRENT_DATE`, a change back to last month's total deletes this month's row, and an edit that changes nothing writes nothing. **The checks:** a category budget save that would take allocated past the total in force is refused, with the amount available to that budget, and a total below allocated is refused, with the amount allocated. Stopping either is never refused. A save that makes things no worse is accepted: allocated can only be over the total after a rollback to a version without the checks, and lowering a budget or raising the total must still save then. **Saves take turns:** every budget save and every total save takes one transaction-level advisory lock, `pg_advisory_xact_lock(554001, 0)` (`lockBudgets()`), before it reads allocated and the total, so two saves at once can't each fit and together go over. A category save takes it before its category row, and a wait of more than 15 seconds fails with SQLSTATE 55P03, is reported, and keeps nothing.

**The total, allocated, and available today, in SQL** (Metabase's `finance_bi` can read the table):

```sql
SELECT t.amount AS total, t.starts_on AS since, a.allocated, t.amount - a.allocated AS available
FROM (
    SELECT COALESCE(SUM(CASE c.period
                          WHEN 'year' THEN (ceil(c.amount * 100 / 12) / 100)::numeric(15,2)
                          ELSE c.amount
                        END), 0) AS allocated
    FROM (
        SELECT DISTINCT ON (transaction_category_id)
               transaction_category_id, starts_on, period, amount
        FROM budget_caps
        WHERE starts_on <= CURRENT_DATE
        ORDER BY transaction_category_id DESC, starts_on DESC
    ) c
    WHERE c.amount IS NOT NULL
) a
LEFT JOIN (
    SELECT starts_on, amount
    FROM budget_totals
    WHERE starts_on <= CURRENT_DATE
    ORDER BY starts_on DESC
    LIMIT 1
) t ON t.amount IS NOT NULL;
```

`total` is `NULL` when no total is in force. For another month, replace `CURRENT_DATE` with that month's last day.

**Spending against the total** (Issue #555) follows the rule for spending against a cap, Expense minus Refund as magnitudes, across **every** category, those with no budget included, so overspending spread over unbudgeted categories still counts. It's the calendar month holding the date, a later day of it included, judged by the total in force on that date: a total carried forward from an earlier month judges each month on its own, and a total changed or stopped later doesn't change an earlier month. With no total in force there's nothing to judge. `budgetTotalProgressOn()` in [`lib/queries/budgets.ts`](../app/lib/queries/budgets.ts) reads it, through `totalInForceOn()` and the same `netSpending()` the category figures use, and `getBudgetTotalProgress()` reads it for a month. The **Budget** tab shows it as the **Total spending** gauge ([Using the app](using-the-app.md#see-spending-against-your-budgets)).

```sql
SELECT t.amount AS total,
       (SELECT COALESCE(SUM(CASE x.transaction_type_id
                              WHEN 2 THEN ABS(x.amount)    -- Expense
                              WHEN 3 THEN -ABS(x.amount)   -- Refund
                            END), 0)
        FROM transactions x
        WHERE x.transaction_type_id IN (2, 3)
          AND x.transaction_date >= date_trunc('month', CURRENT_DATE::timestamp)::date
          AND x.transaction_date <  (date_trunc('month', CURRENT_DATE::timestamp) + interval '1 month')::date
       ) AS actual
FROM (
    SELECT starts_on, amount
    FROM budget_totals
    WHERE starts_on <= CURRENT_DATE
    ORDER BY starts_on DESC
    LIMIT 1
) t
WHERE t.amount IS NOT NULL;
```

No row means no total is in force. For another month, replace each `CURRENT_DATE` with any day of it.

## Liability terms

Decision record: [0011](decisions/0011-liability-rates-and-limits-are-dated-changes-and-fixed-loan-terms-are-account-columns.md), why a liability's rate and limit are kept as dated changes.

A credit card's APR moves with the prime rate and its limit is raised, so a past date range judged by today's terms would report a cost the debt never had (Issue #597, part of #110). `account_terms` holds **changes** to a liability account's terms, each with the date it took effect, and each row restates the whole set in force from that date. `saveLiabilityTerms()` and `deleteLiabilityTerms()` in [`lib/actions/liability-terms.ts`](../app/lib/actions/liability-terms.ts) write it, from the **Rates and limits** card on a liability account's edit page ([`components/accounts/rates-and-limits-card.tsx`](../app/components/accounts/rates-and-limits-card.tsx), Issue #608).

| Column | Holds |
|---|---|
| `account_id` | The account. Deleting it deletes its changes (`ON DELETE CASCADE`) |
| `effective_on` | The date the change took effect, one change per account per date (`account_terms_account_effective_on_key`) |
| `apr` | The APR as a percentage, 0 to 100 with up to three decimals (`account_terms_apr_range`), or `NULL` for not set |
| `credit_limit` | The credit limit, greater than zero (`account_terms_credit_limit_positive`), or `NULL` for not set |

**A loan's fixed terms** are set when it starts and don't change, so they're columns on `accounts`, with no dates of their own (Issue #600). Either can be set alone, and nothing enters or shows them yet.

| Column | Holds |
|---|---|
| `original_principal` | The amount borrowed, greater than zero (`accounts_original_principal_positive`), or `NULL` for not set |
| `maturity_date` | The date the loan is due to be paid off, after `opened_date` when both are set (`accounts_maturity_after_opened`), or `NULL` for not set |

**The terms in force** on a date are the account's row in `account_terms` with the latest `effective_on` on or before it. No row means no terms. A `NULL` value means that term is not set from the row's date, so clearing a value is a change too, and an earlier value doesn't show through it. In SQL the rule is written once, as `termsInForceOn()` in [`lib/queries/liability-terms.ts`](../app/lib/queries/liability-terms.ts), and every read of an account's APR or limit goes through it. The one exception lists the changes themselves: the history that `getLiabilityTerms()`, in the same file, returns with the terms in force (Issue #608). The change form keeps a copy of the rule over that history, `changeInForceOn()` in [`components/accounts/liability-terms-view.ts`](../app/components/accounts/liability-terms-view.ts), only to prefill a new change.

**What the debt figures read.** `getDebtPositions()` in [`lib/queries/debt-cost.ts`](../app/lib/queries/debt-cost.ts) lists every liability account that counts on a date range's last day (today with none, or when the range ends later), with its balance and its terms in force that day, in one statement, so a past range is judged by the APR and limit it had (Issue #598). Each also has its loan terms, which are the same for any day (Issue #600). `v_account_balances_daily` decides which accounts those are, and gives an account its last stored balance on a day since that has none ([Daily balances](#daily-balances)), as for every other balance on the tab (Issue #711). An account isn't listed before its first row, which can be later than its `opened_date`. So the page awaits `ensureTodayBalances()` first, which gives a new card its first row: without one, its limit isn't in the available credit. The figures are on the Liabilities drilldown.

**What the debt costs.** `getDebtCost()`, in the same file, works these out from that list and, for the effective APR, the range's interest and daily balances, with the math in [`lib/metrics/debt-metrics.ts`](../app/lib/metrics/debt-metrics.ts). An account **owes** the negative of its balance, and a card in credit owes nothing. What's left on a balance transfer counts at its promo APR until the promo ends, and the rest of the account's debt counts at its stated APR, or as not set without one.

- **Weighted APR** is Σ(owed × APR) ÷ Σ owed, over the debt that has an APR.
- **Monthly interest** is Σ(owed × APR ÷ 12) over the same debt, rounded once to the cent. It's an estimate: a statement compounds daily.
- **Debt by APR band** covers all debt owed, with a band for debt whose APR isn't set.
- **Effective APR**, for each account, is the interest charged in the date range ÷ the average daily amount owed × 365 ÷ the days the account's balances cover in the range, first and last included. Interest is the rows in a category with the `debt_interest_accrued` role, as in Debt Service, but only on days the account has a balance: interest dated before its opened date is left out. There's none when the account owed something on fewer than 28 of those days, so interest left over after a payoff and cleared within days doesn't read as a huge rate, or when the interest nets to zero or less. An account can have one without a stated APR.

With no stated APR in force on any account there's no debt cost, even while a promo is active or interest was charged. The drilldown shows the first two in its second KPI row, the bands in Debt Mix, and each account's stated and effective APR in the performance table.

**How much credit is in use.** `getCreditUtilization()`, in the same file, works these out from that list too, over the accounts with a credit limit in force:

- **Utilization** is owed ÷ limit, for each account and overall. The read returns the two amounts, and the caller divides them.
- **Available credit** is the limit less what's owed, and never below zero. A card in credit has its limit available, not more. The overall figure adds up each account's, so what one card is over its limit by doesn't come off another's credit.
- **The overall figures** count current liabilities only. A long-term account with a limit, such as a HELOC, is listed on its own, so its large limit doesn't hide how much of the cards' is used. When only long-term accounts have a limit, there are no overall figures.

With no limit in force there's no utilization. The drilldown shows the overall figures in the second KPI row, and each account's in Cards and lines.

**What a loan's balances say.** `getLoanHistory()` in [`lib/queries/loan-progress.ts`](../app/lib/queries/loan-progress.ts) reads a loan's daily balances up to the day `getDebtPositions()` was read for, and gives what a projected payoff needs (Issue #600): whether it has ever owed anything, the day it started owing, the day its debt first fell, and its balance 3 months before that last day. Owing starts again after a day when nothing was owed, and only a fall since then counts. Nothing shows it yet.

**Backdated, never future-dated.** Unlike a budget's changes, which always start this month, a change may take effect on any date from the account's `opened_date` (when set) through its `closed_date` or `CURRENT_DATE`, whichever is earlier, since a rate's history is entered from old statements. A change dated between two others governs only until the next one. The table doesn't check the date, or that the account is a liability. The save action checks the account: it locks the account `FOR NO KEY UPDATE` and then its type `FOR SHARE`, and refuses an account deleted meanwhile and one whose type isn't a liability. Under those locks it refuses a date outside the window, every date when the window is empty (the account form allows an opened date after the closed date or today), and a date that already has another change, even with equal values.

**Changing the account itself.** Saving the account form (`updateAccount()` in [`lib/actions/account.ts`](../app/lib/actions/account.ts)) can't leave a change on an asset or outside its account's dates. While the account has changes, it refuses a type that isn't a liability, an opened date after the first change, and a closed date before the last one; either date can still be cleared. It takes the save action's locks in the same order, the account and then the type being saved, so whichever of the two saves comes second sees what the first one wrote. Loan terms don't refuse a type that isn't a liability: the save clears them, and the audit log keeps the old values. `createAccount()` and `updateAccount()` both save loan terms only on a liability, whatever was posted, by the category read from the type they've locked `FOR SHARE`. Saving an account type (`updateAccountType()` in [`lib/actions/categories.ts`](../app/lib/actions/categories.ts)) refuses a category that isn't a liability while any account of the type has changes or a loan term. It locks the type `FOR NO KEY UPDATE` before it looks, so it waits for a rate change, an account's save, or a new account with loan terms, and it locks no account, which keeps account-then-type the only order.

**Editing and deleting a change.** An edit posts the change's `account_term_id` as `loadedTermId` and rewrites that row, its date included; an edit that changes nothing writes nothing. A change with both values empty clears the terms before it, so it's refused when the account has no earlier change. Deleting the first change, or moving it later, can still leave an empty one first, which reads the same as no terms. A delete takes the account's lock as a save does, so an edit that waits on a delete of the same change is refused as removed.

**Deleting an account** deletes its changes too. An account can be deleted only while no transaction uses it, so its terms judged nothing. Every row written or deleted, a cascaded one included, is in the [audit log](audit-log.md#what-is-covered).

**The terms in force today, in SQL** (Metabase's `finance_bi` can read the table):

```sql
SELECT a.account_name, t.apr, t.credit_limit, t.effective_on AS since
FROM (
    SELECT DISTINCT ON (account_id)
           account_id, effective_on, apr, credit_limit
    FROM account_terms
    WHERE effective_on <= CURRENT_DATE
    ORDER BY account_id DESC, effective_on DESC
) t
JOIN accounts a USING (account_id)
ORDER BY a.account_name;
```

For another date, replace `CURRENT_DATE` with it.

## First-launch database initialization

Everything comes from the `migrate` Compose service, which runs after postgres is healthy. The `postgres` container itself does nothing but start a server: it has no initdb hook and no bind mount, only its data volume (Issue #225).

The migrate service:

0. Creates the databases — `Finances` (or whatever `FINANCE_APP_DB` names), `Finances_Test`, and the Metabase and GlitchTip roles and their databases — from [`init-db/roles/00-create-databases.sql`](../init-db/roles/00-create-databases.sql). Metabase is provisioned only when `MB_DB_PASS` is non-empty, and GlitchTip only when `GLITCHTIP_DB_PASSWORD` is. On a cluster that has never provisioned one, a blank password skips its role and database. Once the database exists, a blank password fails `migrate` on purpose, so the app and the importer, which wait on it, don't start: `migrate` sets the role's password from `.env` on every run, and a blank value would quietly set an empty one (Issues #189, #232). **This runs on every `docker compose up`, not only the first**, which is the point of it living here: it used to be a postgres initdb hook, which runs once on an empty data volume and never again, so a database added later would never appear on an existing volume.
1. Creates the least-privilege service roles, then applies pending Drizzle migrations from [`app/drizzle/migrations/`](../app/drizzle/migrations/) to both `Finances` and `Finances_Test` and grants each role its privileges — see [Roles & privileges](#roles--privileges).
2. Seeds the **app-owned reference rows** (all of `account_type_categories` and `transaction_types`, plus the single `transaction_categories` row id 6 `Other`) into both databases so they start in sync — see [Seed-data taxonomy](#seed-data-taxonomy) for why that one category row ships and the rest do not. This runs on **every** migrate run, not only on an empty database: the seed is purely additive (`ON CONFLICT DO NOTHING`, `setval`, and `UPDATE`s guarded by `WHERE liquidity_class IS NULL`), so **existing Finances user data is never overwritten** and a reference row added to the seed after your database was first created is backfilled automatically. See [Repairing seed drift](#repairing-seed-drift).
3. Seeds `Finances_Test` with mock data: all 19 `account_types`, 44 `transaction_categories`, 9 accounts, ~400 transactions spanning the past 12 months relative to `CURRENT_DATE` at seed time, and one active balance transfer (Visa → Discover, with its fee) linked in `balance_transfers`.
4. Rebuilds `Finances_Test.account_balance_history` so balances are up-to-date as of today.

`finance-app` and `importer` wait on `migrate: service_completed_successfully` before starting. After the migrate service exits, a fresh `Finances` contains only the shared lookups and is ready for the user (or the importer) to populate via normal application use; an existing `Finances` has its lookups reconciled against the current seed and is otherwise untouched. `Finances_Test` contains a full year of mock activity usable by integration tests and for UI development.

### Repairing seed drift

`GET /api/health/seed-data` returns `503` with `"seedData": "drift"` when a row the application depends on by ID is missing or renamed:

```json
{"status":"error","db":"connected","seedData":"drift",
 "drift":[{"table":"transaction_types","id":12,"expected":"Opening Balance","actual":null}]}
```

`actual: null` means the row is **absent**; a string means it was **renamed**.

This endpoint **requires sign-in** — open it in a browser where you already have a session, or it answers `401`. It is a diagnostic you reach for, not a probe: it was split out of `/api/health` in Issue #191, so **seed drift no longer marks the `finance-app` container unhealthy**. Container health now follows liveness alone, because drift is a data problem that restarting cannot fix. Drift still matters — the affected code paths misbehave until you repair it — but you will learn about it from this endpoint rather than from Docker.

For any row that ships in `shared-lookups.sql`, re-running the migrate service is the fix — it re-applies the seed and backfills whatever is missing, without touching your data:

```bash
docker compose run --rm migrate
docker compose up -d --force-recreate finance-app
```

Until Issue #187 this could not self-heal: the Finances seed was skipped whenever the database held any accounts or transactions, so a populated database never received a reference row added later. That is why production ended up permanently missing `transaction_types` id 12 (`Opening Balance`) — the row the opening-balance path writes on every account created with an initial balance.

One case the re-run does *not* cover:

- **A renamed row.** The seed is `ON CONFLICT DO NOTHING`, so it will not rename a row back. Rename it in the UI, or `UPDATE` it to the name in [`app/lib/constants/reference-ids.ts`](../app/lib/constants/reference-ids.ts).

  This is most likely to bite on **`transaction_categories` id 6 `"Other"`**, because `/settings/categories` used to offer that row for editing like any other. Since Issue #178 it ships in `shared-lookups.sql`, so a fresh install has it and no longer reports drift; since Issue #109 it is protected, so it cannot drift again. If you renamed it before that landed, re-running migrate leaves your name in place — the repair is to rename it back in the UI, which is deliberately the one edit protection still allows (see [Protected rows](#protected-rows)).

If you need to repair a database you cannot restart the stack for, the seed's own statement is safe to run by hand:

```sql
INSERT INTO transaction_types (transaction_type_id, transaction_type)
OVERRIDING SYSTEM VALUE VALUES (12, 'Opening Balance')
ON CONFLICT (transaction_type_id) DO NOTHING;

SELECT setval(pg_get_serial_sequence('transaction_types', 'transaction_type_id'),
              GREATEST((SELECT MAX(transaction_type_id) FROM transaction_types), 1));
```

### Editing the shared seed

Because `shared-lookups.sql` is now applied to the live database unconditionally, its idempotency is load-bearing. Every statement in it must be additive and safe to re-run: `INSERT … ON CONFLICT DO NOTHING`, `SELECT setval(…)`, `UPDATE … WHERE <guard>` — no `DELETE`, `TRUNCATE`, `DROP`, `ALTER`, `ON CONFLICT DO UPDATE`, or unguarded `UPDATE`. `npm run check:seed-references` enforces that list on every PR, and CI additionally proves the behavior end-to-end against a populated throwaway database (the "Reference backfill gate").

## Seed-data taxonomy

*Added in Issue #178.* Every lookup row in this database sits somewhere on two independent axes, and where it sits determines which files it belongs in.

1. **Ownership** — does the row **ship with the application** (seeded, the same on every install), or is it **the user's** (created and edited through the UI)?
2. **Coupling** — does code depend on that **specific row** by id or name, or is it just data the user sees?

| | Ships with the app | The user's |
|---|---|---|
| **Code depends on the specific row** | **App-owned reference.** Belongs in `shared-lookups.sql` *and* `SEED_REFERENCES`. | ⚠️ **Not a category — a defect.** Code cannot hard-depend on a row the user may rename or delete. |
| **Code doesn't** | Convenience seed. Optional, and rare — if nothing depends on it, ask why it ships at all. | Pure user data. No seed, no health check. |

The top-right cell is the one that matters. It is not a bucket you file things in; it is a bug report. Anything that lands there gets resolved one of two ways: **ship the row** (move it left) or **stop depending on it** (move it down).

**Where each table sits today:**

| Table / rows | Bucket | Notes |
|---|---|---|
| `transaction_types` (12 rows) | App-owned reference | Seeded; health-checked |
| `account_type_categories` (6 rows) | App-owned reference | Seeded; health-checked |
| `transaction_categories` id 6 `Other` | App-owned reference | The only category that ships — `createAccount()` writes it on every account opened with an initial balance |
| `transaction_categories` — all other rows | Pure user data | Includes the ~15 the Liabilities drilldown reads, which opt in via `reporting_role` rather than by being named in code — see below |
| `transaction_categories` / `accounts` rows an importer parser names | Pure user data | The parser resolves them **by name** at import time and fails loudly when one is absent. Not shipped, not protected, not id-pinned — see [the importer's lookup names](#the-importers-lookup-names) |
| `account_types` rows | Pure user data | `liquidity_class` gets a seeded *default* per known name, via `UPDATE … WHERE liquidity_class IS NULL`, but the rows are yours |
| `balance_transfers` rows | Pure user data | Nothing depends on a specific row. "This card is promotional" is read from the table's dates, not from an account type the user named, which is where a "Balance Transfer Card" type would have put it: the defect cell (Issue #417) |
| `recurring_transactions` rows | Pure user data | Not seeded, in `Finances_Test` either: the scheduler would run a seeded template on every dev server, and move the fixture's totals as its dates came due (Issue #135) |
| `budget_caps` rows | Pure user data | Not seeded, in `Finances_Test` either: integration tests add their own, and a seeded row would collide with them on the `UNIQUE` (Issue #542) |
| `budget_totals` rows | Pure user data | Not seeded, in `Finances_Test` either, for the same reason: one row per month, so a seeded total would collide with every test that sets one (Issue #554) |
| `account_terms` rows | Pure user data | Not seeded, in `Finances_Test` either: integration tests add their own, and a seeded row would collide with them on the `UNIQUE` and sit in every history they read (Issue #597) |

**The case that used to be unresolved.** The Liabilities drilldown filtered on specific `transaction_category_id` values to identify debt payments and accrued interest. Those rows are user data — whether you carry a HELOC is your business — but the queries treated them as app-owned reference data, which put them squarely in the top-right cell. Shipping them was rejected: it would bake one person's loan portfolio into every install and still leave the set unextensible without a code change.

**Issue #111 resolved it by moving the row down, not left.** `transaction_categories` now carries a nullable `reporting_role`, and the aggregates filter on that column instead of on a list of ids. The meaning is an application concept the code owns; *which* categories carry it is the user's answer, given in `/settings/categories` and read at query time. A category you add and tag today is counted today. A fresh install has none tagged and reports zeros — which is now correct rather than a symptom, because it has no debt categories either.

### The importer's lookup names

*Added in Issue [#273](https://github.com/aellington89/finance-stack/issues/273).*

**The same case had a second instance, and it went unrecorded for longer.**
`importer/parsers/paystubs.py` resolved every field by writing the primary key
in: seventeen literals, of which twelve were `transaction_category_id` values
and one an `account_id`. Those thirteen rows are the user's and ship nowhere, so
they sat in the defect cell exactly as the liability pins did — but nothing
named them anywhere a gate could look, so #109 protected them neither and #178
classified them only as "everything else".

The consequence was worse than the liability one. A fresh install reporting
zeros is visible. Here, deleting a pinned category made the next import fail on
a foreign key — loud, and fine — while deleting it and letting the id be
**reused** filed federal income tax under whatever category then occupied that
id, silently and permanently.

**Resolved by moving the row down, like #111 — but only partway.** The parser
resolves through the name → id maps the dispatcher already builds, so a
reordered, deleted-and-reused or renumbered id cannot misfile anything, and a
missing row raises `lookups.MappingError` naming it. What a name does **not**
survive is a rename: renaming the category the parser calls "Federal Income Tax"
stops the import until the parser agrees. That is the residual coupling, and it
is deliberate — the honest trade for a mechanism the user can read.

Going the whole way, as `reporting_role` did, was considered and rejected. A role
answers *which categories are in this bucket*; a parser needs a 1:1 map from one
document label to one category, so it would take about twelve `payroll_*` roles
to say what twelve names already say — a CHECK constraint full of values no
query reads, which
[`reporting-roles.ts`](../app/lib/constants/reporting-roles.ts) rules out, and
one person's benefits elections baked into every install, which is the objection
that rejected shipping the rows in the first place.

**The gate is the dispatcher, not CI.** `importer/parsers/` is gitignored, so no
assertion in this repository can see which rows a parser depends on — there is
nothing for a `findFixtureGaps`-style check to read. A parser instead declares
`REQUIRED_LOOKUPS`, and `poll.py` resolves all of it against the live database
before opening a document, which also catches the case no fixture gate could: a
row deleted in production. What CI covers is the mechanism and one property of
the reference data itself — that no two rows share a name, since a duplicate
makes that name resolvable by nobody and no `UNIQUE` constraint prevents it. See
[importer.md](importer.md#resolving-lookups) and
`importer/tests/test_lookups_live.py`.

The importer does not appear in the three-sources diagram below. It defines no
rows; it reads names at runtime, which is the point.

### Reporting roles

*Added in Issue #111.* A reporting role is what a transaction category **means** to an aggregate, stored on the row rather than inferred from its id or name.

| Role | What it tags |
|---|---|
| `debt_principle_paid` | The principal portion of a loan payment, posted on the liability account |
| `debt_interest_paid` | The interest portion of a loan payment, posted on the liability account |
| `debt_interest_accrued` | Interest charged to the balance rather than paid — accrued loan interest, or a credit-card finance charge |
| `debt_cash_paydown` | A payment reducing the balance without a principal/interest split, e.g. a credit-card applied credit |

Declared in [`lib/constants/reporting-roles.ts`](../app/lib/constants/reporting-roles.ts), which every consumer reads — the query layer, the settings UI, the CI gate and this table's contents.

**Keys are namespaced by domain** (`debt_*`) and the column is `reporting_role`, not `liability_role`. Nothing about the mechanism is liability-specific: a future metric wanting `income_interest_earned` or `investment_dividend` adds a registry entry and a migration widening the CHECK, with no collision and no rename. Only the `debt` domain ships today, deliberately — a role no query reads would be a permitted value that means nothing.

**Only `transaction_categories` carries the column.** `transaction_types` and `account_type_categories` ship with the application, so code naming a specific row of theirs by id is legitimate under the taxonomy rather than a defect. Adding the column there would be a column nothing reads.

**The role set is written twice, and gated.** It appears in the registry and again in the `CHECK` constraint in [`drizzle/schema.ts`](../app/drizzle/schema.ts). Generating one from the other would need `sql.raw`, which `eslint.config.mjs` bans repo-wide — so `npm run check:seed-references` proves the two equal in both directions instead, the same posture `SHIPPED_ROWS` has against `shared-lookups.sql`. A role in the registry but not the constraint is a value the UI offers and the database rejects; one in the constraint but not the registry is a value the database accepts that no query reads.

**Upgrading an existing install.** Migration `0005` backfills the roles onto the fifteen categories the old pinned lists named, matched on **id and name together** — the same self-limiting rule row protection uses, so an install where id 7 is somebody's "Coffee" category is left alone. The backfill lives in the migration rather than in `shared-lookups.sql` on purpose: that file re-runs on every `docker compose up`, where an `IS NULL` guard would silently put a role back on a category you had deliberately cleared. Categories the backfill did not match stay untagged and can be tagged in `/settings/categories`.

### Protected rows

*Added in Issue #109.* The taxonomy above says which rows the application owns. Protection is what stops the UI handing them to the user anyway: `/settings/categories` renders a lock instead of the edit and delete buttons, and the server actions in [`lib/actions/categories.ts`](../app/lib/actions/categories.ts) refuse the same rows so a crafted form submit gets no further.

One rule, in [`lib/constants/protected-rows.ts`](../app/lib/constants/protected-rows.ts):

| Rule | Matched on | Rows |
| --- | --- | --- |
| **App-owned** | id | Every row `shared-lookups.sql` ships — all 12 `transaction_types`, all 6 `account_type_categories`, `transaction_categories` id 6. Declared as `SHIPPED_ROWS` in [`reference-ids.ts`](../app/lib/constants/reference-ids.ts). |

**Shipping is the criterion, not being named by code.** `transaction_types` id 11 `Asset Re-Evaluation` is in no `SEED_REFERENCES` group and no query pins it, but it arrives identically on every install and renaming it buys nothing but divergence. `SEED_REFERENCES` stays the narrower "code depends on this specific row" list that drives the health check; `SHIPPED_ROWS` is a superset of it.

**There used to be a second rule, and Issue #111 removed it.** *Liability pin* locked the ~15 `transaction_categories` rows the Debt Service and Debt Waterfall queries named by id — matched on id **and** current name, so that protection was self-limiting on an install where those ids held unrelated rows. It existed only because the queries had no better handle on those rows. Now that `reporting_role` carries the meaning, renaming "Mortgage Principle" drops it out of nothing, so there is nothing left to protect it from. **Those fifteen categories are fully editable and deletable again** — they are the user's rows, which is what the taxonomy always said they were.

**Renaming back is always allowed.** The rule is "the name must equal the canonical name", not "this row is frozen". An install that renamed id 6 before this landed keeps that name, and a blanket refusal would strand `/api/health/seed-data` at 503 with no way out of the UI. The only rename protection permits is the one that restores the shipped name. Deletes are refused outright.

**It is an application guard, not a database one.** A `BEFORE UPDATE OR DELETE` trigger was considered and rejected: [`vitest-setup.ts`](../app/tests/integration/vitest-setup.ts) re-converges these rows with `ON CONFLICT DO UPDATE`, and the manual `UPDATE` above is the documented repair path. Both are legitimate, and a trigger would break them to stop a mistake nobody makes through `psql`.

`transaction_types` is not on `/settings/categories` at all. Issue #109 removed the Add button and deleted `createTransactionType` rather than guarding it, because a thirteenth type created there is a row nothing in the codebase would recognize — which left a card rendering twelve padlocks and offering no action, since every row the table ships is protected. Rows an install created past id 12 before that are untouched and still editable, on the admin page below.

**Where both tables live now.** [Issue #87](https://github.com/aellington89/finance-stack/issues/87) moved `transaction_types` and `account_type_categories` whole to `/settings/admin`, which requires `role = 'admin'`; `account_type_categories` had never had a card on `/settings/categories` in the first place. Both are the basis of every KPI, so a wrong edit is not one bad row but every dashboard at once — see [Roles](auth.md#roles) for why the split lands there rather than on the whole settings page.

Protection and the role gate answer different questions and are not redundant. Protection says *this row ships with the app* and applies to everyone including admins; the role gate says *this table is reference data* and covers the rows protection cannot know about — the ones an install minted for itself past the shipped range. `transaction_types` update and delete were briefly gated on session alone, on the reasoning that protection already refused all 12 shipped rows so only a self-minted row was reachable. That had the sign backwards: a self-minted row is exactly the user-owned reference data the KPI classification depends on.

### Adding a new reference row

If code will depend on the row:

1. Add it to [`init-db/seeds/shared-lookups.sql`](../init-db/seeds/shared-lookups.sql), following the [contract above](#editing-the-shared-seed).
2. Add a constant for it in [`app/lib/constants/reference-ids.ts`](../app/lib/constants/reference-ids.ts) and list it in the matching `SEED_REFERENCES` group.
3. Add it to the matching `SHIPPED_ROWS` group in the same file. Every shipped row belongs there, whether or not code names it — that is what makes it [protected](#protected-rows).
4. Run `npm run check:seed-references`. It fails if any of the three disagree — including if you reference a table the seed does not populate at all, which is how the id-6 gap survived four releases, and if you ship a row `SHIPPED_ROWS` does not list, which would reach every install editable.

If it is a fixture row that only tests need, it goes in [`init-db/seeds/finances-test-mock-data.sql`](../init-db/seeds/finances-test-mock-data.sql) — not in `vitest-setup.ts`, and not in `shared-lookups.sql`. See [Testing](testing.md).

**Three sources, one direction.** `transaction_categories` is defined in three places, and the gate keeps them pointing the same way rather than letting them drift:

```
shared-lookups.sql          finances-test-mock-data.sql
  (app-owned: id 6)           (Finances_Test fixture rows)
        ▲                              ▲          ▲
        │ SEED_REFERENCES              │ every    │ must be a subset of
        │ must match                   │ role     │ (it is drift-correction,
        │                              │ covered  │  not a definition)
  reference-ids.ts          reporting-roles.ts      vitest-setup.ts
```

> **Do not add a column to those `INSERT` blocks.** The gate's parser reads
> `(<id>, '<name>')` tuples and nothing else, so a third column does not raise an
> error — every row in the block stops matching, the block parses to zero rows,
> and three of the checks above pass over an empty set while reporting success.
> Carry extra columns in a separate `UPDATE`, as the `reporting_role` assignments
> do. `npm run check:seed-references` now fails on an unreadable block rather
> than relying on this paragraph being read.

### Adding a reporting role

Roles are declared as data, so a new one is two edits and a gate run:

1. Add the entry to `REPORTING_ROLES` in [`app/lib/constants/reporting-roles.ts`](../app/lib/constants/reporting-roles.ts) — key (namespaced by domain), label and description. The label and description are what `/settings/categories` renders.
2. If an aggregate should read it, add it to the relevant group constant in the same file (e.g. `DEBT_PAYMENT_ROLES`). A role in no group is a tag the UI offers that no query reads.
3. Widen the `CHECK` on `transaction_categories` in [`app/drizzle/schema.ts`](../app/drizzle/schema.ts), then `npm run db:generate -- --name <description>` so a migration carries it.
4. Tag at least one category with it in [`init-db/seeds/finances-test-mock-data.sql`](../init-db/seeds/finances-test-mock-data.sql), via a separate `UPDATE` — the gate requires it, because an aggregate reading a role no fixture row carries is one the integration suite cannot tell apart from zero.
5. Run `npm run check:seed-references`. It fails if the registry and the CHECK disagree in either direction, or if a role has no fixture coverage.

A role for a **new domain** (assets, income) is the same five steps; nothing is liability-specific. What it additionally needs is a query that reads it — a permitted value no aggregate consumes is the "convenience seed" cell of the taxonomy, and the question to ask is why it exists.

## Roles & privileges

Decision record: [0002](decisions/0002-each-service-connects-as-its-own-least-privilege-role.md), why each service has its own role.

The long-running services do **not** connect as the `postgres` superuser (Issue #130). Each authenticates as its own login role, scoped to what it actually does:

| Role | Used by | Privileges |
|---|---|---|
| `finance_app` | `finance-app` | `SELECT`/`INSERT`/`UPDATE`/`DELETE` on every table **except `users` and `audit_log`, which are `SELECT`-only**; `SELECT` on the views; `USAGE` on the sequences; `EXECUTE` on `rebuild_account_balance(integer)` |
| `finance_importer` | `importer` | `SELECT` + `INSERT` on `transactions` and on `import_log`; `SELECT` on `accounts`, `transaction_categories`, `transaction_types`; `EXECUTE` on `rebuild_account_balance(integer)`. No `UPDATE`, no `DELETE` |
| `finance_bi` | Metabase's Finances connection | `SELECT` on the twelve core base tables and the six views. **Nothing on `users` or `audit_log`**, and no write anywhere |

**The balance rebuild routines** (Issue #394, [0010](decisions/0010-balance-history-is-rebuilt-by-one-definer-function.md)). `rebuild_account_balance(integer)` is `SECURITY DEFINER`: it rewrites an account's balance history with its owner's rights, so `EXECUTE` on it is a write. `finance_app` and `finance_importer` hold it; `finance_bi` doesn't. The importer can ask for a rebuild, but can't choose a value it writes, so it still can only ever add rows. Postgres grants `EXECUTE` on a new function to `PUBLIC`, so the migration and `02-grants.sql` both revoke it. Only `POSTGRES_USER` can run the full rebuild, `rebuild_all_account_balances()`.

**What `finance_bi` deliberately does *not* get is `users` and `audit_log`.** Reusing `finance_app` would have served the same questions — it already holds `SELECT` on everything — but it can read `users.password_hash`, and Metabase permits native SQL, so hiding a table in its admin UI is a display setting rather than a privilege boundary (Issue #249).

A stricter role, `finance_metabase`, held `SELECT` on the four views and nothing else. It was retired in Issue #250: it could not serve questions built directly on `transactions` or `account_balance_history` — and no view gave the latter's daily rows until `v_account_balances_daily` (Issue #711) — so in the whole time it existed nothing was ever pointed at it. Two near-identical credentials for one job is how an operator wires up the wrong one. Getting back to a views-only posture means writing the missing views first; that is the #249 follow-up.

None of them is a superuser, none can create databases or roles, and none has `CREATE` on schema `public` — so no service can add, alter, drop, or truncate a table, and none can reach the `drizzle` migration ledger. Tables stay owned by `POSTGRES_USER`, which is what makes that true.

### Every login role in the cluster

Those three are not the whole story, and describing only them is how a **superuser `metabase_user` went unnoticed** (Issue #239). The full set of roles that can log in:

| Role | Used by | Privilege level |
|---|---|---|
| `finance_app`, `finance_importer`, `finance_bi` | the long-running services and the BI connection | the matrix above |
| `MB_DB_USER` (default `metabase_user`) | Metabase, for its **own metadata database** | Owns `MB_DB_DBNAME` and holds `USAGE`+`CREATE` on its `public` schema — it runs its own schema migrations there. **No cluster attributes, and no `CONNECT` on `Finances`** |
| `GLITCHTIP_DB_USER` (default `glitchtip`) | GlitchTip, for its **own database** | Owns `GLITCHTIP_DB_DBNAME`, converged by [`04-glitchtip-role.sql`](../init-db/roles/04-glitchtip-role.sql) the same way as the Metabase role — it runs its own schema migrations there. **No cluster attributes, and no `CONNECT` on `Finances`** (Issue #232) |
| `POSTGRES_USER` (default `postgres`) | `migrate`, `init-script`, `pg-backup` | Superuser, deliberately — these are maintenance jobs that need DDL and cluster-wide reads, and none has a network-facing surface |

**Exactly one login role is a superuser, and it is the maintenance identity.** That is now an assertion rather than a description: [`assert-grants.sql`](../init-db/roles/assert-grants.sql) sweeps *every* login role in `pg_roles`, exempting only `current_user` — the identity running the gate. A role added later, by a future service or by hand, fails the gate by default instead of being invisible to it, and a role the stack does not declare must additionally hold no `CONNECT` on the database under test.

> Because the exemption is `current_user`, the gate **must be run as the maintenance superuser** or it asserts something subtly different. Every caller already does: CI sets `PGUSER=postgres`, and `verify-db-roles.sh` inherits the `migrate` service's.

### The Metabase metadata database

`MB_DB_USER` is not one of the `finance_*` service roles and is easy to overlook, because it never touches `Finances`. It exists so Metabase can store its own state — questions, dashboards, users, its Quartz job scheduler — in a separate database, and Metabase runs **its own Liquibase migrations against that database at startup**.

That is the whole of what it needs, and it is not superuser:

- **ownership of `MB_DB_DBNAME`**, plus `USAGE` and `CREATE` on its `public` schema, so its startup migrations can create and alter its tables;
- **nothing else** — no `SUPERUSER`, `CREATEDB`, `CREATEROLE`, `REPLICATION` or `BYPASSRLS`, and no access to `Finances` at all.

`PUBLIC` also lost the default `CONNECT`/`TEMPORARY` on that database, which every role in the cluster held until #239 — the same revoke `02-grants.sql` has always applied on the `Finances` side. It holds Metabase's own user table, so it is not a database other services should be able to open a session on.

Order matters if you ever change this: **establish ownership first, strip attributes last**. A role de-privileged before it owns its metadata database cannot migrate it, and the failure surfaces at Metabase's next start rather than in any catalog check — which is why [`verify-db-roles.sh`](../scripts/verify-db-roles.sh) connects as the role and creates a table, and why the change was verified against a running Metabase under `--profile bi`.

Two details worth knowing before you change any of this:

- **The views work without base-table access** because they are created without `security_invoker`, so they execute with the view *owner's* rights. `SELECT` on the view is sufficient on its own. This is what made the retired views-only `finance_metabase` possible, and it still matters: add `security_invoker` to a view and any role reading it needs privileges on the base tables too.
- **`finance_app` is granted broadly and then revoked** (`GRANT … ON ALL TABLES`, then `REVOKE … ON users` and `REVOKE … ON audit_log`) plus `ALTER DEFAULT PRIVILEGES`, so a table added by a future migration is covered automatically. The `audit_log` revoke is what makes the audit trail worth having: the app still *causes* audit rows, because the trigger that writes them is `SECURITY DEFINER` and runs with the table owner's rights, but it cannot forge or delete one ([Audit log](audit-log.md)). The two narrow roles are enumerated instead — if a migration adds a table or view they need, [`init-db/roles/02-grants.sql`](../init-db/roles/02-grants.sql) must be updated by hand.

### How the roles are applied

Roles and grants are applied by the **`migrate` service** on every `docker compose up`, never by a postgres initdb hook. Two reasons: `/docker-entrypoint-initdb.d/` only runs on an empty data directory, so an existing Postgres volume would never gain the roles; and a `GRANT` names tables, so it can only run after migrations have created them. The first reason applies to the databases themselves too, which is why creation joined them there under #225.

| File | Purpose |
|---|---|
| [`init-db/roles/00-create-databases.sql`](../init-db/roles/00-create-databases.sql) | Creates `FINANCE_APP_DB`, `Finances_Test`, and — when `MB_DB_PASS` or `GLITCHTIP_DB_PASSWORD` is set — the Metabase or GlitchTip role and database (Issues #225, #232) |
| [`init-db/roles/01-create-roles.sql`](../init-db/roles/01-create-roles.sql) | Creates the three login roles (cluster-global, so it runs once per migrate run) |
| [`init-db/roles/02-grants.sql`](../init-db/roles/02-grants.sql) | Applies the matrix above to one database; run against `Finances` and `Finances_Test` |
| [`init-db/roles/03-metabase-role.sql`](../init-db/roles/03-metabase-role.sql) | Converges the Metabase metadata role — attributes, ownership, and its password; run against `MB_DB_DBNAME` (Issues #239, #189) |
| [`init-db/roles/04-glitchtip-role.sql`](../init-db/roles/04-glitchtip-role.sql) | Converges the GlitchTip role the same way — attributes, ownership, and its password; run against `GLITCHTIP_DB_DBNAME` (Issue #232) |
| [`init-db/roles/assert-grants.sql`](../init-db/roles/assert-grants.sql) | Asserts the matrix against the catalog — the CI grant gate |

`02-grants.sql` **revokes before it grants**, inside a transaction, so it converges: a privilege widened by hand is removed on the next `up`, and there is no window in which a running app has no access. `01-create-roles.sql`, `03-metabase-role.sql` and `04-glitchtip-role.sql` converge the same way, with an unconditional `ALTER ROLE`.

**One story about out-of-band changes, applied everywhere:** the stack silently converges what it *declares* — the three service roles and the Metabase and GlitchTip roles, attributes and passwords alike — and refuses to be silent about anything else. A login role the stack does not declare is never rewritten by `migrate`; it fails `assert-grants.sql` instead, so an operator who added one deliberately gets told rather than quietly overruled. `POSTGRES_PASSWORD` sits in that second category by necessity rather than by choice: `migrate` cannot converge the credential it authenticates with, so it detects the divergence and reports it instead (Issue #189).

### Verifying the roles

[`scripts/verify-db-roles.sh`](../scripts/verify-db-roles.sh) checks both layers — the catalog matrix, then a behavioural smoke that connects as each role and asserts that permitted statements succeed and forbidden ones are refused with `SQLSTATE 42501`. Writes are rolled back, so it is safe against a populated database:

```bash
docker compose run --rm --entrypoint bash migrate /scripts/verify-db-roles.sh Finances
```

The `migrate` service already carries every variable the script needs, so no `-e` flags are required. CI runs the same script against `Finances_Test` on every PR, and follows it with a **negative check** that widens a role on purpose and asserts the gate rejects it — a gate that cannot fail proves nothing, and this one reported OK for months while a superuser sat beside the roles it was checking.

The metadata-role cases need `MB_DB_PASS` and are skipped with a `skip` line without it; the catalog gate still covers that role's attributes either way. They are also what keeps the rest honest: a connection that never opens now fails the case it appears in, so a wrong password can no longer pass an `allow` case by simply never reaching the statement.

That this script *skips* without `MB_DB_PASS` while `migrate` *requires* it is not a contradiction. `migrate` requires it only when the metadata database exists, because at that point it is setting the password rather than using it; this script can be pointed at any cluster by hand, and refusing to run at all would be worse than covering one role less.

### Rotating a role password

**All but one rotate from `.env` alone. `POSTGRES_PASSWORD` does not, and cannot.**

| Credential | Rotate by | Then restart |
|---|---|---|
| `FINANCE_APP_DB_PASSWORD` | editing `.env` | `finance-app` |
| `FINANCE_IMPORTER_DB_PASSWORD` | editing `.env` | `importer` |
| `FINANCE_BI_DB_PASSWORD` | editing `.env` | nothing — re-enter it by hand in the Metabase admin UI |
| `MB_DB_PASS` | editing `.env` | `metabase` (`--profile bi`) |
| `GLITCHTIP_DB_PASSWORD` | editing `.env` | `glitchtip` (`--profile errors`) |
| `POSTGRES_PASSWORD` | **`\password` first, then `.env`** — see below | everything |

For every one but `POSTGRES_PASSWORD`, edit the value and re-run the migrate service. `01-create-roles.sql`, `03-metabase-role.sql`, and `04-glitchtip-role.sql` each issue an unconditional `ALTER ROLE … PASSWORD`, so the new value takes effect with no manual SQL:

```bash
docker compose run --rm migrate
docker compose up -d --force-recreate finance-app importer
```

Passwords are interpolated into URL-form connection strings, so keep them URL-safe or percent-encode them.

#### Why `POSTGRES_PASSWORD` is different

Not an oversight, and not something a future change can fix by adding another `ALTER ROLE`. The Postgres image applies `POSTGRES_PASSWORD` only through `initdb --pwfile`, inside a branch the entrypoint skips once `$PGDATA/PG_VERSION` exists — so editing it on an existing volume changes nothing. The service roles escape that trap because `migrate` re-asserts them, but **`migrate` authenticates *as* the superuser**. The moment `.env` and the stored password disagree, it cannot connect, so an `ALTER` it would have issued never runs. Re-asserting the superuser password on every `up` would be dead code on the one occasion it mattered (Issue #189).

So the order is inverted: alter the role **first**, then update `.env`.

```bash
docker compose exec postgres psql -U postgres    # then: \password postgres
# set POSTGRES_PASSWORD in .env to the same value
docker compose up -d --force-recreate
```

Get it backwards and the stack fails loudly rather than subtly. [`app/scripts/preflight-superuser.sh`](../app/scripts/preflight-superuser.sh) runs before anything else in the migrate job and turns what used to be a bare `password authentication failed` into the procedure above. `init-script` and `pg-backup` authenticate with the same credential, so they fail alongside it.

### Pointing Metabase at a least-privilege role

Metabase stores its analytics connections in its own metadata database, not in environment variables, so this cannot be wired through `docker-compose.yml` — it is a one-time manual step. In Metabase, go to **Settings → Admin → Databases → your Finances database**, change the username and password, and save.

**Check what it is set to before assuming.** Being a manual step, it is the one part of the least-privilege work that a `docker compose up` cannot apply and no gate can see — and on this deployment it had never been performed. The connection was still the `postgres` superuser long after #130 landed, while this page said otherwise (Issue #249). To read the current value:

```bash
docker compose exec postgres psql -U postgres -d metabase \
  -c "SELECT id, name, details::json ->> 'user' AS db_user FROM metabase_database;"
```

Use **`finance_bi`**, with `FINANCE_BI_DB_PASSWORD`. It is the one role for this job (Issue #250) — it cannot read `users` or `audit_log`, and cannot write.

**Do not use `finance_app` here**, tempting though it is when a question fails on a missing table: it can read `users.password_hash`, and Metabase permits native SQL, so hiding the table in the admin UI does not contain it.

`MB_DB_USER` is a different role and is not what you are editing here — it owns Metabase's *internal* metadata database and has no access to `Finances`. This page used to add "and was never the superuser," which was **wrong**: on the live cluster it carried `SUPERUSER`, `CREATEDB`, `CREATEROLE`, `REPLICATION` and `BYPASSRLS`, widened out-of-band with nothing in the repository recording it. See [Every login role in the cluster](#every-login-role-in-the-cluster) for what it holds now and what asserts it (Issue #239).

## Test database

`Finances_Test` is populated automatically on first launch — no manual seeding is required. The seed artifacts live in [`init-db/seeds/`](../init-db/seeds/) and are applied by the `migrate` Compose service:

| File | Purpose |
|---|---|
| `shared-lookups.sql` | 6 account type categories + 12 transaction types + the one app-owned transaction category (id 6 `Other`), plus `account_types.liquidity_class` defaults for the known asset type names (runs against both DBs, on every migrate run) |
| `finances-test-mock-data.sql` | 19 account types, 44 categories, 9 accounts, ~400 transactions with dates derived from `CURRENT_DATE`, and one balance transfer with its fee |
| `rebuild-balance-history.sql` | Calls `rebuild_all_account_balances()` against `Finances_Test` at seed time, as `scripts/update-account-balance-history.sql` does for `init-script` |

### Refreshing Finances_Test (dates age out)

The mock transaction dates are evaluated once, at seed time. If they drift out of the "past 12 months" window, rebuild the test database from the repository's root, with the stack running and `npm install` done in `app/`:

```bash
make db-reset      # or, without make: cd app && node scripts/reset-test-db.mjs
```

It drops `Finances_Test`, with its users and anything the tests or `npm run dev:verify` wrote to it, then applies this checkout's migrations, grants, and seeds. It never touches the containers or another database, so it also works beside an [installed release](deployment.md), and from a branch whose migrations haven't merged. To sign in to a dev server afterwards, [create your user](auth.md) again.

It reads its settings from the environment, or else from `app/.env.local`, and drops nothing unless `DATABASE_URL`:

- names `Finances_Test`, exactly;
- signs in, as a superuser, since the migrations need one;
- reaches the same server as the `postgres` container. Set `POSTGRES_CONTAINER` if yours has another name.

It also checks that `npm` runs and that the service roles exist, since the rebuild needs both.

Stop any dev server first. An idle one holds no connection, so it wouldn't stop the drop, and its next request would find a half-built database. If something is connected to `Finances_Test`, such as a `psql` session, PostgreSQL waits five seconds and then refuses the drop, and the database is left as it was. If a later step fails, such as a migration, `Finances_Test` is left partly built. The message says where the error is: fix it, then run `make db-reset` again.

For schema changes, see [Making schema changes](schema-changes.md) — never edit the database by hand.
