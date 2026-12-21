# 0011. Liability rates and limits are dated changes, and fixed loan terms are account columns

Date: 2026-12-20 · Status: Accepted · Issue: #110

## Context

[Issue #110](https://github.com/aellington89/finance-stack/issues/110) records a liability's terms
so the Liabilities tab can show what debt costs, how much credit is used, and when loans end
([design doc](../design/liability-terms-and-debt-metrics.md)). Some terms change over a debt's
life: a card's APR moves with the prime rate, its limit is raised, its minimum payment follows the
balance. Others are fixed when the debt starts: a loan's original principal, its maturity date, the
day its payment is due. The tab reads every figure "as of" its date range's end
(`app/app/(app)/dashboard/liabilities/page.tsx`), so a past range judged by today's APR would
report a cost the debt never had. Budget caps faced the same tension and became dated changes
that carry forward ([ADR 0008](0008-budget-caps-are-dated-changes-that-carry-forward.md)).

## Decision

- **`account_terms` holds changes, not terms.** A row has an account, the date it takes effect
  (`effective_on`), and the whole set of changing terms in force from that date: `apr`
  (`numeric(6,3)`, 0 to 100, as a balance transfer's promo APR), `credit_limit`, and
  `minimum_payment`, each nullable. `UNIQUE (account_id, effective_on)`; `ON DELETE CASCADE` from
  `accounts`. The table arrives without `minimum_payment` (#597), which #601 adds with the
  metric that reads it.
- **The terms in force** on a date are the account's row with the latest `effective_on` on or
  before it. A `NULL` value means "not set" from that date. One fragment, `termsInForceOn(date)`
  in `app/lib/queries/liability-terms.ts`, is the only place that rule is written.
- **A change may be backdated, never future-dated:** `effective_on` runs from the account's
  `opened_date`, when set, through its `closed_date` or `CURRENT_DATE`, whichever is earlier, so a
  closed card's past can still be backfilled. This departs from ADR 0008, where every change
  starts this month, because a rate's history is dated by the lender and entered from old
  statements. An `opened_date` later than the earliest change is refused, and so is a
  `closed_date` earlier than the latest one (#607), so every row stays inside that window.
- **A taken date is refused, never overwritten:** a save on a date that already has a change is
  refused unless it's an edit of that change.
- **Only liability accounts have terms or loan columns, on every path.** Each path that pairs an
  account with its type's category locks the `account_types` row `FOR SHARE`: saving terms,
  changing an account's type, and writing loan columns. A category change is a no-key `UPDATE`,
  which `FOR SHARE` blocks and `FOR KEY SHARE` wouldn't. Changing an account with terms to a
  non-liability type is refused, under `FOR NO KEY UPDATE` on the account, not `FOR UPDATE`,
  which would also block every foreign-key insert on it. The account's own loan columns
  (`original_principal`, `maturity_date`, `payment_due_day`) don't refuse that change: its save
  clears them, the form says so first, and the audit log keeps them. Moving an account type out
  of the liability categories is refused while any of its accounts has terms or loan columns,
  since clearing other accounts' fields from a settings page would be silent. Locks are taken
  account first, then type, and the type's own update locks no account, so there's no cycle.
- **Fixed terms are nullable columns on `accounts`:** `original_principal`, `maturity_date`, and
  `payment_due_day` (1 to 31; a day past a month's end means its last day), edited in place in the
  account form. A refinance is a new account.
- **An account is a credit line when it has a credit limit in force.** There's no revolving or
  installment kind.

## Consequences

- Any past range reads the APR and limit it had, from the table alone, once their history is
  entered; an account with no history reads as having no terms, not today's.
- Every read of the changing terms goes through `termsInForceOn()`, never `account_terms` rows
  directly.
- Changing one term restates the others in its row, so the form prefills them from the terms in
  force on the chosen date.
- A scheduled change (a promo ending next month) can't be entered ahead of time; it's entered on
  the day, or backdated afterward.
- The audit log keeps every change too, but the table is the history.
- Every row stays visible and removable: no account can hold terms the edit page hides. Each
  new writer that pairs an account with a type (a future import of accounts, say) takes the same
  `FOR SHARE` lock, and each lock pair keeps a race test.
- The previous image ignores the table and the columns, so each migration is
  `backward-compatible`.

## Alternatives considered

- **Every term a column on `accounts`:** simplest, but a past range shows today's APR, and once a
  value is overwritten its history is gone.
- **A 1:1 side table with the current terms:** separates the fields, but costs a join and still
  keeps no history.
- **Every term dated, the fixed ones too:** one rule, but dating a maturity date or an original
  principal adds a date to every edit for a value that doesn't change.
- **Terms on a non-liability account kept but inert,** with every query joining through the
  liability categories: no guards or lock pairs, but rows nobody can see or remove once the card
  hides, which reappear if the type changes back.
- **A row per field change:** a change touches one value, but reading one date's terms takes a
  `DISTINCT ON` per field, or a pivot, over untyped values.
- **A revolving or installment kind on account types:** would hide the fields that don't apply,
  but adds an app-owned attribute to user-defined types, with a migration and a settings control,
  for what having a limit already says.
