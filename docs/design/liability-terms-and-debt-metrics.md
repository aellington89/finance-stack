# Liability terms and debt metrics

| Field     | Value                |
| --------- | -------------------- |
| Status    | Accepted             |
| Date      | 2026-12-20           |
| Issues    | #110                 |
| Milestone | Phase 6 — Features   |

## Summary

The Liabilities tab can say how much is owed and how it moved, but not what the debt costs, how
close a card is to its limit, when a loan ends, or what is due next. This design records the
lender's terms on liability accounts and builds the metrics they unlock: the weighted-average APR,
the monthly interest run-rate, credit utilization, loan payoff progress, upcoming minimum payments,
a payoff plan with a debt-free date, the debt-to-income ratio, and the equity in a mortgaged or
financed asset. The key decision is the storage: terms that change over a debt's life (the APR,
the credit limit, the minimum payment) are dated changes that carry forward, as budget caps are
(ADR 0008), so a past date range reads the terms it had; terms fixed when the debt starts (the
original principal, the maturity date, the payment due day) are plain columns on `accounts`.

## Context and problem

- **What the tab shows today.** Four balance KPIs (`app/app/(app)/dashboard/liabilities/page.tsx:92`),
  the allocation treemap, the trend chart, the debt mix by account type (`:152`), the
  balance-transfer tracker (`:157`), the debt waterfall, Debt Service (`:164`), and the performance
  table. Every figure is read "as of" the date range's end or across the range.
- **No terms are stored.** `accounts` holds a name, a type, an identifier, the opened and closed
  dates, and a liquidity class (`app/drizzle/schema.ts:78-94`). The only rate anywhere is a balance
  transfer's promo APR, `numeric(6,3)` from 0 to 100 (`app/drizzle/schema.ts:259`, `:274`).
- **The balance-transfer projection guesses.** It projects a card's non-promo debt at the promo
  APR "because the card's standard APR isn't recorded yet (#110)"
  (`app/lib/metrics/balance-transfer-payoff.ts`, stated again in `docs/database.md:113`).
- **Debt Service estimates principal.** `principalPaid` is `payments + interestAccrued`
  (`app/lib/queries/liabilities-drilldown.ts:660`), labeled "Principal Paid (estimated)" with a
  footnote (`app/components/dashboard/debt-service-summary.tsx:112`, `:286`). Since #111, though,
  a payment can already post as separate legs whose categories carry the `debt_principle_paid` and
  `debt_interest_paid` reporting roles (`app/lib/constants/reporting-roles.ts:61-76`), as the test
  data's mortgage and HELOC do (`init-db/seeds/finances-test-mock-data.sql:70-76`). The exact
  figure is "a one-line change" that was deliberately not taken
  (`app/lib/constants/reporting-roles.ts:118-124`). So the per-transaction split column #110 first
  proposed (its Phase 4) isn't needed.
- **The math exists.** The tracker already has the monthly rate (`monthlyRate`,
  `app/lib/metrics/balance-transfer-payoff.ts`), the payment that clears a debt by a date
  (`requiredPayment`), a projected balance (`projectedDebt`), a pace from recent
  payments (`monthlyPace`), and the split of a card's balance between its promos and the
  rest (`splitCardBalance`).
- **Liability accounts are app-owned categories.** An account is a liability when its type's
  category is current or non-current liability (`LIABILITY_CATEGORY_IDS`,
  `app/lib/queries/liability-categories.ts`); the types themselves are user data. Nothing tells a
  credit line from an installment loan.
- **Why now.** #110 was sized L at triage on 2026-11-21 and must be split before it's ready. #580
  (amortization schedules) and the payoff tracker both name this issue as the source of the APR,
  principal, and term they need.

## Goals

- Record each liability's APR, credit limit, and minimum payment as they change, with the date
  each took effect, and each loan's original principal, maturity date, and payment due day.
- Show what the debt costs: the weighted-average APR, the monthly interest at today's rates, and
  the effective APR the interest actually charged implies.
- Show credit utilization, overall and per card, and the credit still available.
- Show each loan's progress: how much is paid down, and when it will be paid off at the current
  pace against its maturity.
- Show the minimum payments due in the next 30 days.
- Plan a payoff: the order and the debt-free date by highest APR first and by smallest balance
  first, with an optional extra monthly amount.
- Show the debt-to-income ratio and the equity and loan-to-value of a financed asset, once
  research settles their definitions.
- Correct Debt Service's principal and the balance-transfer projection with data the app has.

## Non-goals

- **A per-transaction principal and interest split** on `transactions`. Posted legs with reporting
  roles already carry it (Context); issue I uses them.
- **Statement import.** Terms are typed in; matching statements or a lender's feed is out of scope.
- **Generating an amortization schedule** from a loan's terms. That follows #580, which reads
  these fields.
- **Credit score estimates.** The scoring models aren't public, so the app shows the utilization
  figure, not a score. Coloring utilization by threshold was a non-goal here too, until #657
  reversed that and added five bands.
- **Daily compounding.** Interest figures use APR ÷ 12 on the balance, the planning approximation
  the tracker already documents (`monthlyRate`, `app/lib/metrics/balance-transfer-payoff.ts`).
- **Future-dated terms,** such as a rate change scheduled for next month. A change takes effect
  on a date up to today.
- **Variable-rate indexes** (prime plus a margin). A rate change is entered as a new APR.

## Proposal

### Data

Three migrations from `npm run db:generate` (docs/schema-changes.md): issue A creates
`account_terms`, issue D adds two `accounts` columns, and issue E adds `minimum_payment` to
`account_terms` and `payment_due_day` to `accounts`.

**`account_terms`** (issue A; ADR 0011): a row is a change to a liability account's terms, not
the terms themselves. It holds the whole set in force from its date, so a change to one value
restates the others, as the form prefills them.

| Column            | Type             | Rule                                                        |
| ----------------- | ---------------- | ----------------------------------------------------------- |
| `account_term_id` | identity         | Primary key                                                 |
| `account_id`      | `integer`        | `NOT NULL`, foreign key to `accounts`, `ON DELETE CASCADE`  |
| `effective_on`    | `date`           | `NOT NULL`; `UNIQUE (account_id, effective_on)`             |
| `apr`             | `numeric(6,3)`   | Nullable; `CHECK (apr >= 0 AND apr <= 100)`, as `promo_apr` |
| `credit_limit`    | `numeric(15,2)`  | Nullable; `CHECK (credit_limit > 0)`                        |
| `minimum_payment` | `numeric(15,2)`  | Added by issue E; nullable; `CHECK (minimum_payment >= 0)`  |

- **In force on a date:** the account's row with the latest `effective_on` on or before it. A
  value that's `NULL` in that row means "not set" from that date, so clearing a field is a change
  too. One fragment, `termsInForceOn(date)` in a new `app/lib/queries/liability-terms.ts`, writes
  that rule, mirroring `capsInForceOn()` (`app/lib/queries/budgets.ts:29`): `DISTINCT ON
  (account_id)` with both sort keys `DESC`, so a backward scan of the `UNIQUE` serves it.
- **Backdated, never future-dated:** unlike budget caps, a change may take effect on any date from
  the account's `opened_date` (when set) through its `closed_date` or `CURRENT_DATE`, whichever is
  earlier, since APR history comes from old statements. A change dated between two rows governs
  only until the next one.
- **Moving `opened_date` or `closed_date`:** `updateAccount` refuses an `opened_date` later than
  the account's earliest `effective_on`, with a field error: "Opened date can't be after the first
  rate change, on YYYY-MM-DD." It refuses a `closed_date` earlier than the latest one too: "Closed
  date can't be before the last rate change, on YYYY-MM-DD." So every row stays inside the rule
  above.
- **The cascade:** deleting an account takes its terms with it. An account can be deleted only
  when no transaction uses it (`app/lib/actions/account.ts:183-199`), so its terms judged nothing.
- **Grants and audit:** the audit trigger is installed on the table (ADR 0003), `finance_app` gets
  it through its default privileges, `finance_bi` gets `SELECT`, and `finance_importer` nothing;
  `init-db/roles/assert-grants.sql` asserts all three, as it does for `balance_transfers`
  (`init-db/roles/assert-grants.sql:196-202`).

**`accounts` columns** for terms fixed when the debt starts, all nullable, written by the account
form:

| Column               | Type            | Rule                                                    | Issue |
| -------------------- | --------------- | ------------------------------------------------------- | ----- |
| `original_principal` | `numeric(15,2)` | `CHECK (original_principal > 0)`                        | D     |
| `maturity_date`      | `date`          | `CHECK (maturity_date > opened_date)` when both are set | D     |
| `payment_due_day`    | `smallint`      | `CHECK (payment_due_day BETWEEN 1 AND 31)`              | E     |

These three are the account's **loan columns** wherever the guards below name them,
`payment_due_day` included, since a due day is a liability's term too.

- **Maturity date, not a term length:** the term is derived from `opened_date`, which accounts
  already hold, and a date can't drift from a start the user edits. The form takes a date.
  `accountFormSchema` refines "Maturity date must be after the opened date" with an authored
  message, so the `CHECK` is a backstop and never surfaces as `actionFailure`'s generic "Failed to
  update account".
- **A due day, not a due date:** it recurs monthly. A day past a month's end means its last day,
  as the recurring schedule anchors (`app/lib/recurring/schedule.ts`).
- **A refinance** is a new account, as a lender treats it. Editing these fields rewrites them in
  place; the audit log keeps the old values.

**Effect on existing data:** none. Every new column is nullable and every account starts with no
terms, so every page reads as today until terms are entered. Each migration's marker is
`backward-compatible`: the previous image ignores the new table and selects `accounts` by named
columns, and the terms it can't see stay in the database for the next upgrade.

### Interfaces

**Server actions** (issue A, `app/lib/actions/liability-terms.ts`), each behind
`requireActionUser()`, validated with Zod on the server (docs/input-validation.md), and run
through `auditedTransaction`:

| Action                 | Input                                                               | Effect                                                                                       |
| ---------------------- | ------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `saveLiabilityTerms`   | `accountId`, `effectiveOn`, `apr?`, `creditLimit?`, `loadedTermId?` | Without `loadedTermId`, inserts a change; with it, updates that row, its date included        |
| `deleteLiabilityTerms` | `accountTermId`                                                     | Deletes one change                                                                           |

- **A date that's taken is refused, never overwritten:** a save whose `effectiveOn` already has a
  row other than `loadedTermId` is refused: "There's already a change on YYYY-MM-DD. Edit that one
  instead." A save whose `loadedTermId` no longer exists is refused: "This change was removed.
  Reload to see the current history." So a second tab can't silently replace a change the first one
  added, or bring back one it deleted. Two edits of one change aren't guarded: the last save wins,
  and the audit log keeps the values it replaced. The recurring form's `loadedNextRunDate` guards
  against a background job's writes (`app/lib/actions/recurring-transaction.ts`), and none writes
  `account_terms`.
- **Validation:** `apr` matches the promo APR's rule (0 to 100, up to three decimals);
  `creditLimit` is a positive amount of up to 13 digits and 2 decimals; `effectiveOn` is a
  `YYYY-MM-DD` date from `opened_date` through `closed_date` or `CURRENT_DATE`, whichever is
  earlier, read in SQL. Each message is
  authored, as `accountFormSchema` does (`app/lib/validations/account.ts:13-19`).
- **Only liability accounts have terms, on every path** (ADR 0011). Each path that pairs an
  account with its type's category locks the `account_types` row `FOR SHARE`. A category change is
  a no-key `UPDATE`, so `FOR KEY SHARE` wouldn't block it.
  - `saveLiabilityTerms` locks the account `FOR NO KEY UPDATE`, then its type `FOR SHARE`, and
    refuses unless the category is a liability: "Only liability accounts have rates and limits."
  - `updateAccount` (`app/lib/actions/account.ts:100`) locks the account `FOR NO KEY UPDATE`, then
    the target type `FOR SHARE`, and refuses to move an account with `account_terms` rows to a
    non-liability type: "Remove this account's rates and limits first." Its own loan columns
    don't block the move: the same save clears them (the account form, below), since they're on
    the row being saved, the form says they'll go, and the audit log keeps the old values.
    `FOR NO KEY UPDATE` conflicts with the save's own `FOR NO KEY UPDATE`, which is all the pair
    needs. `FOR UPDATE` would also block the `FOR KEY SHARE` that every foreign-key insert
    on the account takes (the importer's transactions, the recurring scheduler, balance rows), and
    CLAUDE.md reserves it for a guard on deleting a cascade parent (Issue #542).
  - From issue D, `createAccount` (`app/lib/actions/account.ts:26`) and `updateAccount` lock the
    type `FOR SHARE` when they write loan columns.
  - `updateAccountType` (`app/lib/actions/categories.ts:519`), which today changes the category
    with no check, locks its own row `FOR NO KEY UPDATE` and refuses to leave the liability
    categories while any account of the type has terms or loan columns: "Accounts of this type
    have rates, limits, or loan terms. Remove them first." Here loan columns refuse too, rather
    than being cleared: a settings change shouldn't silently blank fields on accounts the user
    isn't looking at.
  - **Lock order:** account, then type. `updateAccountType` locks no account, so there's no cycle.
- **No-op saves:** a save whose values equal the row already on that date compares in SQL (`IS
  NOT DISTINCT FROM`, cast to `numeric`) and returns before writing, as `runChange()` does in
  `app/lib/actions/budget.ts`, so the audit log records no empty update.
- **Audit:** each insert, update, and delete is one `account_terms` row in the audit log, named
  for the signed-in user (docs/audit-log.md).
- **The account form** (issues D and E) gains `originalPrincipal`, `maturityDate`, and
  `paymentDueDay` in `accountFormSchema`, sent only for a liability type and set to `NULL` by
  `createAccount` and `updateAccount` for any other, so changing a liability account to another
  type clears its loan columns in that save. `AccountTypeOption`
  (`app/components/accounts/account-form.tsx:49`) gains the type's category id so the form knows;
  D and E can land in either order, and whichever lands first adds it.
- **Issue E** adds `minimumPayment?` to `saveLiabilityTerms`.

**Queries** (`app/lib/queries/liability-terms.ts` and `liabilities-drilldown.ts`), each reading
balances and terms as of one date it's given:

| Query                                          | Returns                                                                                 | Issue |
| ---------------------------------------------- | --------------------------------------------------------------------------------------- | ----- |
| `getLiabilityTerms(accountId, today)`          | The terms in force today, through `termsInForceOn`, and the account's changes, newest first | A3    |
| `getDebtCost(dateFrom, dateTo)`                | Weighted APR, coverage, monthly interest run-rate, effective APR, debt by APR band      | B     |
| `getCreditUtilization(dateTo)`                 | Overall utilization, available credit, and a row per account with a limit               | B     |
| `getLoanProgress(dateTo)`                      | Per loan: paid-down share, projected payoff month at pace, maturity, status             | D     |
| `getUpcomingObligations(today)`                | Each minimum due in the next 30 days, whether it's paid, and the unpaid total           | E     |
| `getPayoffPlan(today, extra, includeLongTerm)` | Both strategies' order, payoff month per account, debt-free date, and total interest    | F     |

**The metrics,** each defined once in a pure, unit-tested function where it isn't SQL.

- **Owed:** `max(0, −balance)`, the one definition every metric below uses, as the tracker's
  `debtCents` does (`app/lib/metrics/balance-transfer-payoff.ts`). A card in credit owes
  nothing: it adds no debt, no utilization, and no weight to the APR.
- **The promo rule:** a card with an active balance transfer counts each promo balance at its
  promo APR until its `promo_end_date`, and the rest of its debt at its standard APR, splitting
  the card through `splitCardBalance`. After a promo ends, its balance joins the rest. A
  card with promos but no standard APR in force counts its promo balances, and leaves the rest
  out as having no APR. The weighted APR, the run-rate, the bands, and the payoff plan all apply
  this rule, through one pure function that issue B's first PR adds and F's simulation calls
  each month, so F depends on B.
- **Weighted-average APR:** Σ(owed × APR) ÷ Σ owed over open liabilities with a balance owed and
  an APR in force on the range's end, by the promo rule. Debt with no APR is left out of both
  sums, and the card says how much debt the figure covers ("Covers $12,400 of $15,000").
- **Monthly interest run-rate:** Σ(owed × APR) ÷ 12 over the same debt, by the promo rule, summed
  in whole cents and thousandths of a percent and rounded once to the cent
  (`summarizeDebtCost()`, `app/lib/metrics/debt-metrics.ts`). It doesn't go through
  `monthlyRate`, whose float can put an exact half cent just under it, a cent too low once rounded.
- **Effective APR:** the interest accrued over the range (the `debt_interest_accrued` role), on days
  the account has a balance, ÷ the average daily amount owed, annualized by 365 ÷ the days its
  balances cover in the range, first and last included. Shown per account beside its stated APR;
  blank where it owed something on fewer than 28 of those days or the range accrued nothing.
- **APR bands:** `0%`, under 5%, 5–10%, 10–20%, 20% and over, and Not set, on the range's end. By
  the promo rule, a card can fall in two bands.
- **Credit utilization:** Σ owed ÷ Σ credit limit over open accounts in the current-liability
  category (`LIABILITY_CURRENT_CATEGORY_ID`, app-owned) with a limit in force on the range's end.
  **Available credit:** Σ max(limit − owed, 0) over the same accounts. A long-term liability with
  a limit, such as a HELOC classed as long-term, still gets its own row and gauge, but stays out
  of the overall figures, so its large limit doesn't hide the cards' use. An account counts as a
  credit line exactly when it has a limit (no new account kind).
- **Paid down:** 1 − owed ÷ original principal, clamped to 0–100%, as a whole percent rounded down,
  for accounts with an original principal.
- **Projected payoff:** the month the amount owed reaches zero at `monthlyPace` over the last 3
  months, with interest at the APR in force (`loanPayoff()`, `app/lib/metrics/loan-progress.ts`).
  None is projected without an APR, or until the loan has owed something for those 3 months and its
  debt first fell at least 2 months ago, since a new loan paid on schedule would read as years
  behind. A debt that has never fallen doesn't wait for a first fall. "Not at this pace" when the
  pace doesn't cover the interest, or the payoff is over 600 months away.
- **Loan status** (`loanStatus()`, in the same file): the payoff month against the maturity month.
  Within 4 months either side is on track, since a loan at 3% to 12% APR paid exactly on schedule
  projects up to 4 months early or late; otherwise it's ahead or behind by the months between
  them, and behind when the payoff is "Not at this pace". From the maturity date on, a loan that
  still owes is past maturity. A debt that has never fallen has no status until then, since it may
  not be due yet.
- **Upcoming obligations:** for each open liability with a balance owed, a minimum payment in
  force today, and a due day, the next due date on or after today, listed when it's within 30
  days. A minimum is **Paid** when the payments posted on the account after its previous due date,
  through today, add up to at least the minimum; a paid row stays listed, marked Paid, and drops
  out of the total. A payment is a row whose category has one of Debt Service's payment roles
  (`DEBT_PAYMENT_ROLES`, `app/lib/constants/reporting-roles.ts:126-130`), the rows Debt Service
  already counts as payments. Other rows that lower the debt don't count: a merchant refund (the
  `Refund` type, `REFUND_TYPE`, `app/lib/constants/reference-ids.ts:11`), or a balance transfer's
  outgoing leg, whose category carries no role (`init-db/seeds/finances-test-mock-data.sql:418`).
  Counting rows with `related_account_id` set was rejected for that reason: a transfer to another
  card would mark the source card's minimum paid. An account whose payments carry no role is
  never marked Paid, and the card's note says which payments count.
- **Payoff plan:** a month-by-month simulation from today over the accounts with a balance owed,
  an APR, and a minimum payment, in the current-liability category unless `includeLongTerm` is
  set. Each account pays its minimum, the extra goes to the target (highest APR first, or smallest
  balance first), and a paid-off account's minimum rolls into the extra. Within a card, promo
  balances follow the promo rule, and the card's payments go to its balances in the tracker's
  order (`byPayoffOrder`, `app/lib/metrics/balance-transfer-payoff.ts`). **Each minimum stays
  at today's amount** for the whole plan, though a card's real minimum falls with its balance; the
  card says so. Capped at 600 months; an account whose minimum doesn't cover its interest is
  flagged and left out. Accounts missing an APR or a minimum are listed as not included, with
  which one is missing.

### User experience

```mermaid
flowchart LR
  A[Account edit page] -->|Rates and limits card| B[Change dialog]
  B -->|save| C[(account_terms)]
  A -->|account form: loan terms, due day| D[(accounts)]
  C --> E[Liabilities tab]
  D --> E
  E --> F[Debt cost and utilization]
  E --> G[Loan progress]
  E --> H[Upcoming minimums]
  E --> I[Payoff plan]
```

**Entering terms (issue A).** A liability account's edit page gains a **Rates and limits** card
beside **Balance transfers**, mirroring `BalanceTransfersCard` and its dialog
(`app/app/(app)/accounts/[id]/edit/page.tsx:74`, `app/components/accounts/balance-transfers-card.tsx`,
`balance-transfer-dialog.tsx`). It shows the terms in force today and a history list, newest
first, each row with **Edit** and **Delete**. **Add a change** opens a dialog with **Effective
from** (default today, from the page's `CURRENT_DATE`), **APR (%)**, and **Credit limit**,
prefilled with the terms in force on the chosen date. Empty state: "No rates or limits yet. Add
the APR and, for a card or line of credit, its limit." A non-liability account shows no card; the
guards in Interfaces mean it never has terms to hide.

- **Focus:** Delete sends focus to **Add a change**, and a refused save's row dialog closes to the
  opener while it `isConnected`, else to **Add a change** (`focusOnClose`, CLAUDE.md, PR #572).
  The dialog reads its save target (the row, or a new one) when it opens (`saveTarget`, PR #572).
- **Errors:** field errors under each field; a refused save (a date taken, a change removed, the
  account no longer a liability) in the dialog's alert, as the balance-transfer dialog does.
- **The list** is a `<ul role="list">` (CLAUDE.md, PR #558).

**The account form (issues D and E)** shows a **Loan terms** group (Original principal, Maturity
date) and **Payment due day** only when the selected type is a liability. Switching an account
that has any of them to another type hides the group and shows a note under **Account Type**:
"Saving clears this account's loan terms." E adds the due day to it: "Saving clears this account's
loan terms and payment due day." The save then clears them. It's refused instead while the account
has rates and limits, with the message in Interfaces, since those live on the **Rates and limits**
card the new type won't show.

**The Liabilities tab (issues B, D, E, F),** each section shown only when some account has the
terms it needs, so the tab is unchanged for anyone who enters none:

- **Debt cost** (B): a second KPI row of three cards: Weighted APR (with its coverage line),
  Monthly interest, and Credit utilization (with Available credit under it, and "Current
  liabilities" in its title). Figures stay at the first row's `text-5xl` only if they fit at
  1280 px; a percentage does, and Monthly interest is checked at five figures (the KPI cards
  already clip wide figures).
- **By APR** (B): a second tile group in `DebtMixBreakdown`
  (`app/components/dashboard/debt-mix-breakdown.tsx:33`) under "By type", with no toggle, so no
  new control.
- **Cards and lines** (B): per-account utilization with `GaugeBadge`
  (`app/components/charts/gauge-badge.tsx:54`), over 100% marked as over the limit, long-term
  accounts with a limit grouped after the current ones. Stated and effective APR join the
  performance table's account rows. Since #657, the gauges and the Credit utilization figure are
  colored in five bands (from 0, 1, 10, 30, and 50%), and the gauges end at 100%.
- **Loan progress** (D): a card listing each loan with a progress bar (paid down), the projected
  payoff month with the pace and APR it's worked out from, and the maturity, with its status in
  words beside an icon, not in color.
- **Upcoming minimums** (E): "Next 30 days, from today", a list of due date, account, amount, and
  **Paid** where it applies, and the unpaid total. It reads today, not the range; its heading says
  so, and a note says what counts as paid: "Paid counts payments in a category with a Debt
  Service payment role, since the last due date."
- **Payoff plan** (F): "From today", the two strategies side by side, each with its debt-free
  month, total interest, and order, and the note "Assumes today's minimum payments stay the
  same." A GET form holds **Extra per month** (an amount) and **Include long-term loans** (a
  checkbox), submitted as the search parameters `extra` and `longterm`, both validated on the
  server, with `scroll={false}`. The form carries `dateFrom` and `dateTo` as hidden inputs, so a
  submit keeps the range, and its button shows a pending state until the new render arrives,
  since the tab has no `loading.tsx`. The plan is shareable and needs no client state.

Every section works in both themes and at 375, 768, and 1280 px, uses no animation beyond the
existing charts', and states its figures in text, not color alone.

### Security and privacy

- **The trust boundary** is the two new actions, the guards added to `updateAccount`,
  `createAccount`, and `updateAccountType`, and the three new account fields, all validated on the
  server, behind sign-in, and audited (Interfaces). The `extra` and `longterm` search parameters
  are parsed on the server and ignored when invalid.
- **No file or network access,** and no new dependency.
- **Privacy:** terms are as sensitive as balances. They stay in the database, readable by
  `finance_bi` as the rest is, never logged; test fixtures use made-up figures (the repository is
  public).

### Compatibility and migration

- **Backward-compatible** throughout (Data). Rolling back by re-pinning the previous image hides
  the new figures and leaves the entered terms in place.
- **Nothing irreversible:** no existing column changes, and no existing row is rewritten.
- **Docs that state the old rule,** found by searching each guide for the changed thing's name
  (docs/PROCESS.md, Definition of Ready). docs/using-the-app.md has no Liabilities topic today.
  - docs/using-the-app.md, "Add an account", step 4's optional fields: gains **Original
    principal**, **Maturity date** (D), and **Payment due day** (E).
  - "Edit, close, or delete an account", Good to know: gains the type-change refusal for an
    account with rates and limits (A), that deleting an account deletes its rates and limits (A),
    and that changing a liability account to another type clears its loan terms and due day (D).
  - "Manage categories and account types", Good to know: gains the category-change refusal (A).
    Step 4's "count toward the debt totals on the **Liabilities** tab" is reread in I, whose spec
    decides what it then means.
  - "Track a balance transfer", Tips: the tracker projects the rest of a card's debt at its APR
    when one is recorded (C).
  - New topics: "Record a card's or loan's rates and limits" (A), and one for reading the new
    Liabilities sections, added to by B, D, E, and F. E's part says which payments mark a minimum
    paid, and that a category needs a Debt Service payment role for its payments to count.
  - docs/database.md: the table list (`:19`) gains `account_terms`, and a new **Liability terms**
    section beside **Balance transfers** states the in-force rule and the guards (A). `:113` and
    the comment at `app/lib/metrics/balance-transfer-payoff.ts` become "when the card's
    standard APR isn't recorded" (C).
  - The Debt Service footnote (`app/components/dashboard/debt-service-summary.tsx:286`) and the
    reporting-roles comment (`app/lib/constants/reporting-roles.ts:118-124`) (I).

## Alternatives considered

| Option | Pros | Cons | Why not chosen |
| ------ | ---- | ---- | -------------- |
| Every term a column on `accounts` (#110's Option A) | Simplest; no join | A past range shows today's APR and limit; history entered later can't be told from today's; a rate change rewrites the past | The tab is read "as of" a range's end, and the history can't be recovered once overwritten |
| A 1:1 `account_terms` side table (#110's Option B) | Separates liability fields | A join for no gain, and still no history | Same flaw as A, with more code |
| Every term dated, the fixed ones too | One rule for all fields | A maturity date or original principal doesn't change; dating them adds a date to every edit for nothing | The fixed terms are facts of the account |
| A row per field change (account, field, date, value) | A change touches one value | Three `DISTINCT ON`s, or a pivot, to read one date's terms; untyped values | The snapshot reads in one fragment, and the form prefills the rest |
| A revolving or installment kind on account types | Hides fields that don't apply | A new app-owned attribute on user-defined types, a migration and a settings control, for what the entered fields already say | Having a limit is what makes a credit line |
| Terms on a non-liability account kept but inert | No guards or lock pairs | Rows nobody can see or remove once the card hides, which reappear if the type changes back | Guarding both paths keeps every row visible and removable |
| Every account with a limit in overall utilization, and every qualifying account in the payoff plan | No category rule | A HELOC's limit hides the cards' use, and a 30-year mortgage sets the debt-free date | The app-owned current-liability category separates them, with long-term loans one checkbox away |
| Refuse an account's type change while it has loan columns, as for terms | One rule for both | The form hides the fields the user would have to blank first: switch back, clear, save, then switch | The columns are on the row being saved, the form says they'll go, and the audit log keeps them |
| Mark a minimum paid by every amount that lowers the debt, or by rows with `related_account_id` set | No dependence on category roles | A refund, or a balance transfer to another card, marks the minimum paid | Debt Service's payment roles already name the rows that are payments |
| A `principal_amount` and `interest_amount` on `transactions` (#110's Phase 4) | One row per payment | Duplicates what posted legs with reporting roles already record (#111) | Issue I uses the legs |
| Payoff plan inputs in client state | No round trip | Lost on reload; a second source of the figures | A search parameter keeps the server the source |

## Risks

| Risk | Likelihood | Impact | Mitigation |
| ---- | ---------- | ------ | ---------- |
| Weighted APR misleads when only some debt has an APR | High at first | Medium | The coverage line, and debt with no APR left out rather than counted at 0% |
| APR ÷ 12 differs from a statement's daily-compounded interest | Certain | Low | Labeled an estimate, as the tracker is; effective APR shows the actual |
| The payoff plan's fixed minimums pay a card down faster than its falling minimum would, so its debt-free date is early | Certain | Low | The card's note, which names the assumption |
| Projections at the 3-month pace swing with one large payment | Medium | Low | The tracker's pace window (`MIN_PACE_WINDOW_DAYS`) and wording ("at this pace") |
| A save racing a type change, either an account's or its type's category, leaves terms on an asset | Low | Low | The `FOR SHARE` lock on the type in every path, and a race test per pair (Interfaces), as in Issue #542 |
| Five new queries slow a page whose parallel queries add up on a one-CPU Postgres | Medium | Low | A read-only timing check in B's and F's specs, for the `splitCardBalance` replay and the simulation |
| The new cards widen the KPI row past 1280 px | Medium | Low | A layout check at 1280 and 375 in each UI part (wide-figure history, Issue #144) |
| The parts run past their estimates, as this repo's table-and-dialog features have | High | Low | Split below to about 400 lines each from merged precedents; each sub-issue's spec re-estimates and re-splits before `stage: ready` |

## Delivery plan

Phase 6 issues keep descriptive titles without roadmap ids (docs/PROCESS.md, "Older issues"), so
the letters are this doc's names for them, beside each issue's number. Each becomes a sub-issue of #110, which closes when
they do. Estimates mirror merged PRs: #542's table (478 lines besides the snapshot), actions
(1,039), and tab (1,350); #417's payoff module (924), edit-page card (912), and Liabilities
section (675); #543's figures (497) and gauges (404). docs/PROCESS.md's rates apply: two to three
lines of test per line of code for a lock or race part, and about 350 lines for a new
keyboard-operable control with its focus tests. Each PR below is planned at about 400 lines or
fewer.

| Id  | Issue | Size | Priority | PRs | Depends on |
| --- | ----- | ---- | -------- | --- | ---------- |
| A1  | Liabilities: store rates and credit limits with the dates they took effect (#597) | M | P2 | 4: the table, `termsInForceOn`, and ADR 0011 (~420); save inserts (~420); the date rules and delete (~310); edits, and the delete's lock with its race (~420) | None |
| A2  | Liabilities: keep rates and limits on liability accounts only (#607) | M | P2 | 2: `updateAccount`'s guards with three races (~400); `updateAccountType`'s guard with two (~300) | A1 |
| A3  | Liabilities: enter rates and limits on an account's edit page (#608) | M | P2 | 3: the read-only card (~350); the change dialog (~400); delete, mounting the card, the guide, and the CHANGELOG (~350) | A1, A2 |
| B   | Liabilities: show debt cost and credit utilization (#598) | M | P2 | 3: the queries, with the promo rule's function (~400); the KPI row (~300); the APR tiles and gauges (~400) | A1 |
| C   | Balance transfers: project non-promo debt at the card's APR (#599) | S | P2 | 1 (~250) | A1 |
| D   | Liabilities: record loan terms and show payoff progress (#600) | M | P2 | 9: the columns, the maturity refine, and the type-change clear (~330); `updateAccountType`'s guard extended to loan columns, with its races (~230); the payoff math (~315); the status math (~310); loan terms and balance history reads (~350); `getLoanProgress` (~310); the Loan progress card (~385); the form's Loan terms fields (~220); those fields on the form, with the clearing note, the guide, and the CHANGELOG (~355) | A1, A2 |
| E   | Liabilities: show minimum payments due in the next 30 days (#601) | M | P2 | 3: the columns, with the form and dialog fields (~400); the query with its payment-role Paid check (~350); the card (~350) | A1, A3 |
| F   | Liabilities: plan a payoff and project a debt-free date (#602) | M | P2 | 4: the simulation's strategies and roll-over (~400); promo balances through B's promo rule, and negative amortization (~350); the query and card (~400); the form, with its range inputs, pending state, and focus tests (~350) | A1, B, E |
| G   | Liabilities: show the debt-to-income ratio (#603) | S | P3 | 1 (~300), after `/research` | E |
| H   | Accounts: show equity and loan-to-value for financed assets (#604) | M | P3 | 2–3, after `/research` and its own spec | D |
| I   | Debt Service: report exact principal paid from posted legs (#605) | S | P2 | 1 (~250) | None |

A is delivered as three issues, A1 to A3, split by #597's design review on 2026-12-20; elsewhere
in this doc, issue A means all three, and where #597, #607, or #608 differs from this doc, the
issue wins. A1 and I can start at once. B and C need only A1's `termsInForceOn` to start, but
nobody can enter a rate or limit until A3 mounts the card, so the PR that adds B's or C's
CHANGELOG entry and guide topic waits for A3. D follows A2, since it extends A2's guards, and E follows A3, since its minimum
payment goes in A3's dialog. A3 follows A2, because mounting the card is the first path users
have to write terms. F follows B and E, using B's promo rule and E's minimums. Each issue's
changelog entry goes in its PR that makes it visible; A3's covers A1 to A3.

## Testing strategy

- **Unit** (`test:unit`): the metric functions (owed for a card in credit, the promo rule before
  and after a promo's end and with no standard APR, weighted APR, run-rate, bands with a card in
  two, utilization with a long-term limit left out, paid down clamped, next due date across short
  months, the Paid check, the payoff simulation's order, roll-over, promo balances, negative
  amortization, and its 600-month cap), and the action schemas, the maturity refine among them.
- **Integration** (`test:integration`, `Finances_Test`): `termsInForceOn` on a date before the
  first change, between changes, on a change's date, and after a clearing row; each action's
  writes and refusals (a taken date, a removed `loadedTermId`, an `opened_date` after the first
  change, a type change with terms, a type's category change with loan columns), its audit rows
  after a `maxAuditId()` watermark, and the no-op save writing nothing; a type change that clears
  an account's loan columns, with its audit row; the Paid check counting a payment-role leg and
  ignoring a refund and a balance transfer's outgoing leg in the same cycle;
  a race test per lock pair (save against an account's type change, against a move of its
  `opened_date` past the change, against a move of its `closed_date` before it, and against a
  type's category change; an account's type change against that type's category change; an edit
  against a delete of the same change, delete first) with `waitForBlockedSessions()`; the grants in `assert-grants.sql`; each query on fixtures with a
  change inside the range, not on its first day (docs/PROCESS.md, Tests). Suites empty
  `account_terms` in `beforeEach`.
- **Component** (`test:jsdom`): the dialog posts every field it edits; Delete and a refused save
  send focus where Experience says; the account form shows its clearing note when a liability
  account with loan terms switches type; each Liabilities section is absent with no terms and
  present with them; the payoff form submits with a range set and keeps it.
- **Timing:** B's and F's specs add a read-only timing check of their queries against the live
  database, beside the page's current total.
- **E2E:** none new by default; the walk-through below covers the flows. If issue A's card needs
  one, it gets its docs/testing.md entry.
- **Manual:** each UI part walks its docs/using-the-app.md topic in `dev:verify` at 375 and 1280
  px in both themes, with before and after screenshots in the PR.

## Open questions

Deferred to their issues, each of which gets its own spec before it can be ready:

1. **G: which income, and which payments?** (`stage: research`) The lending definition divides
   required monthly debt payments by gross monthly income, but the app records take-home deposits
   under the Income type (`INCOME_TYPE`, `app/lib/constants/reference-ids.ts:12`). `/research`
   settles the definition, its label (for example "Debt payments to take-home pay"), and whether
   a recurring housing cost counts, from primary sources.
2. **H: how a loan is tied to its asset.** (`stage: research`) A mortgage and a HELOC can share
   one house, and a car loan has one car: a `secured_by_account_id` column on `accounts`, or a
   link table. `/research` compares them, and where equity and LTV show (the Net Worth or Assets
   tab).
3. **I: the exact formula and its label.** (`stage: design`) The candidate is the one
   `app/lib/constants/reporting-roles.ts:118-124` names, principal paid plus cash paydown. I's
   spec decides it, what Debt Service's label says when some accounts post separate legs and
   others don't, and what step 4 of "Manage categories and account types" then says.

## Decision records

- **ADR 0011** (Proposed, in this PR): liability rates and limits are dated changes that carry
  forward; fixed loan terms are account columns; only liability accounts have either, guarded on
  every path. Issue A's first PR sets it to Accepted.
