# Liability terms and debt metrics

| Field     | Value                |
| --------- | -------------------- |
| Status    | Draft                |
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
  (`app/lib/queries/balance-transfer-payoff.ts:38-43`, stated again in `docs/database.md:113`).
- **Debt Service estimates principal.** `principalPaid` is `payments + interestAccrued`
  (`app/lib/queries/liabilities-drilldown.ts:591`), labeled "Principal Paid (estimated)" with a
  footnote (`app/components/dashboard/debt-service-summary.tsx:112`, `:286`). Since #111, though,
  a payment can already post as separate legs whose categories carry the `debt_principle_paid` and
  `debt_interest_paid` reporting roles (`app/lib/constants/reporting-roles.ts:61-76`), as the test
  data's mortgage and HELOC do (`init-db/seeds/finances-test-mock-data.sql:70-76`). The exact
  figure is "a one-line change" that was deliberately not taken
  (`app/lib/constants/reporting-roles.ts:118-124`). So the per-transaction split column #110 first
  proposed (its Phase 4) isn't needed.
- **The math exists.** The tracker already has the monthly rate (`monthlyRate`,
  `app/lib/queries/balance-transfer-payoff.ts:261`), the payment that clears a debt by a date
  (`requiredPayment`, `:271`), a projected balance (`projectedDebt`, `:291`), a pace from recent
  payments (`monthlyPace`, `:241`), and the split of a card's balance between its promos and the
  rest (`splitCardBalance`, `:422`).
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
- **Credit score estimates, or utilization thresholds colored as good or bad.** The scoring
  models aren't public, so the app shows the figure and marks only a balance over the limit.
- **Daily compounding.** Interest figures use APR ÷ 12 on the balance, the planning approximation
  the tracker already documents (`app/lib/queries/balance-transfer-payoff.ts:264-270`).
- **Future-dated terms,** such as a rate change scheduled for next month. A change takes effect
  on a date up to today.
- **Variable-rate indexes** (prime plus a margin). A rate change is entered as a new APR.

## Proposal

### Data

Two migrations from `npm run db:generate` (docs/schema-changes.md), each in the first issue that
needs it, plus a column each in issues D and E.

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
  the account's `opened_date` (when set) through `CURRENT_DATE`, since APR history comes from old
  statements. A change dated between two rows governs only until the next one.
- **The cascade:** deleting an account takes its terms with it. An account can be deleted only
  when no transaction uses it (`app/lib/actions/account.ts:183-199`), so its terms judged nothing.
- **Grants and audit:** the audit trigger is installed on the table (ADR 0003), `finance_app` gets
  it through its default privileges, `finance_bi` gets `SELECT`, and `finance_importer` nothing;
  `init-db/roles/assert-grants.sql` asserts all three, as it does for `balance_transfers`
  (`init-db/roles/assert-grants.sql:196-202`).

**`accounts` columns** for terms fixed when the debt starts, all nullable, written by the account
form:

| Column               | Type            | Rule                                                   | Issue |
| -------------------- | --------------- | ------------------------------------------------------ | ----- |
| `original_principal` | `numeric(15,2)` | `CHECK (original_principal > 0)`                       | D     |
| `maturity_date`      | `date`          | `CHECK (maturity_date > opened_date)` when both are set | D     |
| `payment_due_day`    | `smallint`      | `CHECK (payment_due_day BETWEEN 1 AND 31)`             | E     |

- **Maturity date, not a term length:** the term is derived from `opened_date`, which accounts
  already hold, and a date can't drift from a start the user edits. The form takes a date.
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

| Action                    | Input                                                                  | Effect                                                  |
| ------------------------- | ---------------------------------------------------------------------- | ------------------------------------------------------- |
| `saveLiabilityTerms`      | `accountId`, `effectiveOn`, `apr?`, `creditLimit?`, `loadedTermId?`    | Inserts the change, or updates the row on that date     |
| `deleteLiabilityTerms`    | `accountTermId`                                                        | Deletes one change                                      |

- **Validation:** `apr` matches the promo APR's rule (0 to 100, up to three decimals);
  `creditLimit` is a positive amount of up to 13 digits and 2 decimals; `effectiveOn` is a
  `YYYY-MM-DD` date from `opened_date` through `CURRENT_DATE`, read in SQL. Each message is
  authored, as `accountFormSchema` does (`app/lib/validations/account.ts:13-19`).
- **Locking:** a save locks the account `FOR NO KEY UPDATE` and checks, inside the transaction,
  that its type's category is a liability. `updateAccount` locks it `FOR UPDATE` and refuses to
  change a liability with terms to a non-liability type: "Remove this account's rates and limits
  first." (CLAUDE.md's parent-and-child lock rule, Issue #542.)
- **No-op saves:** a save whose values equal the row already on that date compares in SQL (`IS
  NOT DISTINCT FROM`, cast to `numeric`) and returns before writing, as `runChange()` does in
  `app/lib/actions/budget.ts`, so the audit log records no empty update.
- **Audit:** each insert, update, and delete is one `account_terms` row in the audit log, named
  for the signed-in user (docs/audit-log.md).
- **The account form** (issues D and E) gains `originalPrincipal`, `maturityDate`, and
  `paymentDueDay` in `accountFormSchema`, sent only for a liability type and set to `NULL` by
  `createAccount` and `updateAccount` (`app/lib/actions/account.ts:26`, `:96`) for any other.
  `AccountTypeOption` (`app/components/accounts/account-form.tsx:49`) gains the type's category id
  so the form knows.
- **Issue E** adds `minimumPayment?` to `saveLiabilityTerms`.

**Queries** (`app/lib/queries/liability-terms.ts` and `liabilities-drilldown.ts`), each reading
balances and terms as of one date it's given:

| Query                       | Returns                                                                                   | Issue |
| --------------------------- | ----------------------------------------------------------------------------------------- | ----- |
| `getLiabilityTermsHistory`  | An account's changes, newest first                                                        | A     |
| `getDebtCost(dateFrom, dateTo)` | Weighted APR, coverage, monthly interest run-rate, effective APR, debt by APR band    | B     |
| `getCreditUtilization(dateTo)`  | Overall utilization, available credit, and a row per card                             | B     |
| `getLoanProgress(asOf)`     | Per loan: paid-down share, projected payoff date at pace, maturity                        | D     |
| `getUpcomingObligations(today)` | Each minimum payment due in the next 30 days, and their total                         | E     |
| `getPayoffPlan(today, extra)`   | Both strategies' order, payoff month per account, debt-free date, and total interest  | F     |

**The metrics,** each defined once in a pure, unit-tested function where it isn't SQL:

- **Weighted-average APR:** Σ(|balance| × APR) ÷ Σ|balance| over open liabilities with a non-zero
  balance and an APR in force on the range's end. A card with an active promo counts its promo
  balances at their promo APR and the rest at its standard APR, through `splitCardBalance`.
  Accounts with no APR are left out of both sums, and the card says how much debt the figure
  covers ("Covers $12,400 of $15,000").
- **Monthly interest run-rate:** Σ(|balance| × monthlyRate(APR)) over the same accounts.
- **Effective APR:** the interest accrued over the range (the `debt_interest_accrued` role) ÷ the
  average daily balance, annualized by 365 ÷ the range's days. Shown per account beside its stated
  APR; blank where the range accrued nothing.
- **APR bands:** `0%`, under 5%, 5–10%, 10–20%, 20% and over, and Not set, on the range's end.
- **Credit utilization:** Σ|balance| ÷ Σ credit limit over open accounts with a limit in force on
  the range's end. **Available credit:** Σ max(limit − |balance|, 0). An account counts as a
  credit line exactly when it has a limit (no new account kind).
- **Paid down:** 1 − |balance| ÷ original principal, for accounts with an original principal.
  **Projected payoff** is the month the balance reaches zero at `monthlyPace` with interest at the
  APR in force, compared with the maturity date (ahead, on track, behind); "Not at this pace" when
  the pace doesn't cover the interest.
- **Upcoming obligations:** for each open liability with a balance, a minimum payment in force
  today, and a due day, the next due date on or after today; those within 30 days.
- **Payoff plan:** a month-by-month simulation over the accounts with a balance, an APR, and a
  minimum payment. Each pays its minimum, the extra goes to the target (highest APR first, or
  smallest balance first), and a paid-off account's minimum rolls into the extra. Capped at 600
  months; an account whose minimum doesn't cover its interest is flagged and left out. Accounts
  missing an APR or a minimum are listed as not included, with which one is missing.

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
the APR and, for a card or line of credit, its limit." A non-liability account shows no card.

- **Focus:** Delete sends focus to **Add a change**, and a refused save's row dialog closes to the
  opener while it `isConnected`, else to **Add a change** (`focusOnClose`, CLAUDE.md, PR #572).
  The dialog reads its save target (the row, or a new one) when it opens (`saveTarget`, PR #572).
- **Errors:** field errors under each field; a refused save (a date taken, the account no longer a
  liability) in the dialog's alert, as the balance-transfer dialog does.
- **The list** is a `<ul role="list">` (CLAUDE.md, PR #558).

**The account form (issues D and E)** shows a **Loan terms** group (Original principal, Maturity
date) and **Payment due day** only when the selected type is a liability; switching to another
type hides them and the save clears them.

**The Liabilities tab (issues B, D, E, F),** each section shown only when some account has the
terms it needs, so the tab is unchanged for anyone who enters none:

- **Debt cost** (B): a second KPI row of three cards: Weighted APR (with its coverage line),
  Monthly interest, and Credit utilization (with Available credit under it). Figures stay at the
  first row's `text-5xl` only if they fit at 1280 px; a percentage does, and Monthly interest is
  checked at five figures (the KPI cards already clip wide figures).
- **By APR** (B): a second tile group in `DebtMixBreakdown`
  (`app/components/dashboard/debt-mix-breakdown.tsx:33`) under "By type", with no toggle, so no
  new control.
- **Cards and lines** (B): per-account utilization with `GaugeBadge`
  (`app/components/charts/gauge-badge.tsx:49`), over 100% marked as over the limit. Stated and
  effective APR join the performance table's account rows.
- **Loan progress** (D): a card listing each loan with a progress bar (paid down), the projected
  payoff month, and the maturity, with its status in words as well as color.
- **Upcoming minimums** (E): "Next 30 days", a list of due date, account, and amount, and a total.
  It reads today, not the range; its heading says so.
- **Payoff plan** (F): the two strategies side by side, each with its debt-free month, total
  interest, and order; an **Extra per month** amount field submitted as a search parameter
  (`extra`, validated on the server, `scroll={false}`), so the plan is shareable and needs no
  client state.

Every section works in both themes and at 375, 768, and 1280 px, uses no animation beyond the
existing charts', and states its figures in text, not color alone.

### Security and privacy

- **The trust boundary** is the two new actions and the three new account fields, all validated
  on the server, behind sign-in, and audited (Interfaces). The `extra` search parameter is parsed
  as an amount on the server and ignored when invalid.
- **No file or network access,** and no new dependency.
- **Privacy:** terms are as sensitive as balances. They stay in the database, readable by
  `finance_bi` as the rest is, never logged; test fixtures use made-up figures (the repository is
  public).

### Compatibility and migration

- **Backward-compatible** throughout (Data). Rolling back by re-pinning the previous image hides
  the new figures and leaves the entered terms in place.
- **Nothing irreversible:** no existing column changes, and no existing row is rewritten.
- **Docs that state the old rule:** `docs/database.md:113` and the comment at
  `app/lib/queries/balance-transfer-payoff.ts:38-43` (issue C), the Debt Service footnote and the
  reporting-roles comment (issue I), and the Liabilities and Accounts topics in
  docs/using-the-app.md, searched for each changed figure by name (docs/PROCESS.md, Definition of
  Ready).

## Alternatives considered

| Option | Pros | Cons | Why not chosen |
| ------ | ---- | ---- | -------------- |
| Every term a column on `accounts` (#110's Option A) | Simplest; no join | A past range shows today's APR and limit; history entered later can't be told from today's; a rate change rewrites the past | The tab is read "as of" a range's end, and the history can't be recovered once overwritten |
| A 1:1 `account_terms` side table (#110's Option B) | Separates liability fields | A join for no gain, and still no history | Same flaw as A, with more code |
| Every term dated, the fixed ones too | One rule for all fields | A maturity date or original principal doesn't change; dating them adds a date to every edit for nothing | The fixed terms are facts of the account |
| A row per field change (account, field, date, value) | A change touches one value | Three `DISTINCT ON`s, or a pivot, to read one date's terms; untyped values | The snapshot reads in one fragment, and the form prefills the rest |
| A revolving or installment kind on account types | Hides fields that don't apply | A new app-owned attribute on user-defined types, a migration and a settings control, for what the entered fields already say | Having a limit is what makes a credit line |
| A `principal_amount` and `interest_amount` on `transactions` (#110's Phase 4) | One row per payment | Duplicates what posted legs with reporting roles already record (#111) | Issue I uses the legs |
| Payoff plan inputs in client state | No round trip | Lost on reload; a second source of the figures | A search parameter keeps the server the source |

## Risks

| Risk | Likelihood | Impact | Mitigation |
| ---- | ---------- | ------ | ---------- |
| Weighted APR misleads when only some accounts have an APR | High at first | Medium | The coverage line, and accounts with no APR left out rather than counted at 0% |
| APR ÷ 12 differs from a statement's daily-compounded interest | Certain | Low | Labeled an estimate, as the tracker is; effective APR shows the actual |
| Projections at the 3-month pace swing with one large payment | Medium | Low | The tracker's pace window (`MIN_PACE_WINDOW_DAYS`) and wording ("at this pace") |
| A save racing an account's type change leaves terms on an asset | Low | Low | The lock pair in Interfaces, with a race test as in Issue #542 |
| The new cards widen the KPI row past 1280 px | Medium | Low | A layout check at 1280 and 375 in each UI part (wide-figure history, Issue #144) |
| The parts run past their estimates, as this repo's table-and-dialog features have | High | Low | Estimates below mirror #417 and #542's merged PRs; `/implement` re-splits |

## Delivery plan

Phase 6 issues keep descriptive titles without roadmap ids (docs/PROCESS.md, "Older issues"), so
the letters are this doc's names for them. Each becomes a sub-issue of #110, which closes when
they do. Estimates mirror merged PRs: #542's table (478 lines besides the snapshot), actions
(1,039), and tab (1,350); #417's edit-page card (912) and Liabilities section (675); #543's
figures (497) and gauges (404).

| Id  | Issue | Size | Priority | PRs | Depends on |
| --- | ----- | ---- | -------- | --- | ---------- |
| A   | Liabilities: record rates and credit limits over time | M | P2 | 3: the table and `termsInForceOn` with ADR 0011 (~450); the actions (~600, split if past 400 at `/implement`); the Rates and limits card (~650) | None |
| B   | Liabilities: show debt cost and credit utilization | M | P2 | 2: the queries (~500); the KPI row, APR tiles, and gauges (~550) | A |
| C   | Balance transfers: project non-promo debt at the card's APR | S | P2 | 1 (~250) | A |
| D   | Liabilities: record loan terms and show payoff progress | M | P2 | 2: the columns and form fields (~450); the Loan progress card (~450) | None; uses A's APR when present |
| E   | Liabilities: show minimum payments due in the next 30 days | M | P2 | 2: the columns, form, and dialog fields (~450); the card (~400) | A |
| F   | Liabilities: plan a payoff and project a debt-free date | M | P2 | 2: the pure simulation (~500); the card and `extra` parameter (~450) | A, E |
| G   | Liabilities: show the debt-to-income ratio | S | P3 | 1 (~300), after `/research` | E |
| H   | Accounts: show equity and loan-to-value for financed assets | M | P3 | 2–3, after `/research` and its own spec | D |
| I   | Debt Service: report exact principal paid from posted legs | S | P2 | 1 (~250) | None |

A, D, and I can start at once; B, C, and E follow A. Each issue's changelog entry goes in its PR
that makes it visible.

## Testing strategy

- **Unit** (`test:unit`): the metric functions (weighted APR with a promo split, run-rate, bands,
  utilization, paid down, next due date across short months, the payoff simulation's order,
  roll-over, negative amortization, and its 600-month cap), and the action schemas.
- **Integration** (`test:integration`, `Finances_Test`): `termsInForceOn` on a date before the
  first change, between changes, on a change's date, and after a clearing row; each action's
  writes and refusals, its audit rows after a `maxAuditId()` watermark, and the no-op save writing
  nothing; the type-change race with `waitForBlockedSessions()`; the grants in
  `assert-grants.sql`; each query on fixtures with a change inside the range, not on its first day
  (docs/PROCESS.md, Tests). Suites empty `account_terms` in `beforeEach`.
- **Component** (`test:jsdom`): the dialog posts every field it edits; Delete and a refused save
  send focus where Experience says; each Liabilities section is absent with no terms and present
  with them.
- **E2E:** none new by default; the walk-through below covers the flows. If issue A's card needs
  one, it gets its docs/testing.md entry.
- **Manual:** each UI part walks its docs/using-the-app.md topic in `dev:verify` at 375 and 1280
  px in both themes, with before and after screenshots in the PR.

## Open questions

Deferred to their issues, each of which starts at `stage: research` and gets its own spec before
it can be ready:

1. **G: which income, and which payments?** The lending definition divides required monthly debt
   payments by gross monthly income, but the app records take-home deposits under the Income
   type (`INCOME_TYPE`, `app/lib/constants/reference-ids.ts:12`). `/research` settles the
   definition, its label (for example "Debt payments to take-home pay"), and whether a recurring
   housing cost counts, from primary sources.
2. **H: how a loan is tied to its asset.** A mortgage and a HELOC can share one house, and a car
   loan has one car: a `secured_by_account_id` column on `accounts`, or a link table. `/research`
   compares them, and where equity and LTV show (the Net Worth or Assets tab).

## Decision records

- **ADR 0011** (Proposed, in this PR): liability rates and limits are dated changes that carry
  forward; fixed loan terms are account columns. Issue A's first PR sets it to Accepted.
