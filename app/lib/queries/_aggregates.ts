import { sql, type SQL } from "drizzle-orm";

/**
 * Shared SQL fragments for the query layer.
 *
 * These return Drizzle `SQL` fragments (a single `SELECT` column each) so the
 * repeated `SUM(CASE WHEN …)` blocks live in one place and their null/rounding
 * handling stays consistent. They do NOT touch the database.
 *
 * Aliases go through `sql.identifier`, which quotes and escapes them, rather
 * than `sql.raw` (Issue #179). They are static internal identifiers either way,
 * so this is not a fix for a live hole — it is what lets the `sql.raw` ban in
 * eslint.config.mjs be absolute instead of a rule with exceptions.
 */

/**
 * The body of an `IN (…)` list, as one bound placeholder per value:
 *
 *   sql`t.account_id IN (${valueList(accountIds)})`   ->   IN ($1, $2, $3)
 *
 * The query modules use raw `sql` templates with a `t` alias rather than the
 * Drizzle query builder, so `inArray()` is not available to them — it emits the
 * fully-qualified `"transactions"."account_id"`, which does not resolve against
 * the alias. This is the parameterized stand-in, and the reason none of those
 * modules needs to reach for `sql.raw` to build a list (Issue #179).
 */
export function valueList(values: readonly (string | number)[]): SQL {
  return sql.join(
    values.map((value) => sql`${value}`),
    sql`, `
  );
}

/**
 * The categories carrying any of `roles`, as a subquery for an `IN (…)`:
 *
 *   sql`t.transaction_category_id IN (${categoryIdsWithRoles(DEBT_PAYMENT_ROLES)})`
 *
 * This is what replaced the hard-coded id lists the Liabilities drilldown used
 * to filter on (issue #111). Resolving membership in the database rather than
 * in TypeScript is the point: the set is whatever the user has tagged at query
 * time, so a category they add and tag today is counted today, with no code
 * change and no second round trip to fetch ids first.
 *
 * Every role is bound as a parameter, so this composes under the `sql.raw` ban
 * the same way `valueList` does (see docs/input-validation.md).
 */
export function categoryIdsWithRoles(roles: readonly string[]): SQL {
  return sql`
    SELECT transaction_category_id FROM transaction_categories
    WHERE reporting_role IN (${valueList(roles)})
  `;
}

/**
 * Pattern A — sum a transaction amount for a single transaction type:
 *
 *   SUM(CASE WHEN t.transaction_type_id = <typeId> [AND <predicate>]
 *            THEN ABS(t.amount) ELSE 0 END) AS <alias>
 *
 * The optional `predicate` adds extra CASE conditions (e.g. the date-window
 * arms of the to-date comparison query).
 *
 * Assumes the `transactions` table is aliased `t` in the surrounding query.
 */
export function sumAmountByType(
  typeId: number,
  alias: string,
  predicate?: SQL
): SQL {
  const guard = predicate ? sql` AND ${predicate}` : sql``;
  return sql`SUM(CASE WHEN t.transaction_type_id = ${typeId}${guard} THEN ABS(t.amount) ELSE 0 END) AS ${sql.identifier(alias)}`;
}

/**
 * Pattern B — the balance on one date, of the accounts that count that day
 * (Issue #711):
 *
 *   COALESCE(SUM(b.balance) FILTER (WHERE b.balance_date = (<date>)::date), 0) AS <alias>
 *
 * `date` is `string | SQL`: a `YYYY-MM-DD` string, or a SQL expression such as
 * cappedAtToday().
 *
 * Assumes `v_account_balances_daily` is aliased `b` in the surrounding query.
 * The view decides which accounts count (ADR 0012), so the caller adds no rule
 * of its own.
 */
export function balanceOn(date: string | SQL, alias: string): SQL {
  return sql`COALESCE(SUM(b.balance) FILTER (WHERE b.balance_date = (${date})::date), 0) AS ${sql.identifier(alias)}`;
}

/**
 * A range's start or end, as a day that can have balances: `date`, or today when
 * it's later than that or there's none (Issue #711). The balance views stop at today,
 * so a single-day read of a later date finds no rows, and shows $0.00.
 */
export function cappedAtToday(date?: string): SQL {
  // LEAST skips a NULL.
  return sql`LEAST((${date ?? null})::date, CURRENT_DATE)`;
}

/**
 * Pattern C — is a balance-transfer promo active on `date`? (Issue #417)
 *
 *   (p.amount < 0 AND p.transaction_date <= D AND D < bt.promo_end_date)
 *
 * A promo is active on the half-open interval [posting date, promo_end_date):
 * the posting's own day counts, and the end day does not. This is the one
 * place that rule is written down in SQL. The tracker card, the debt-mix split,
 * the performance badge and the debt cost all read the one query that composes
 * it (getActiveTransferBalances() in balance-transfers.ts), so the answer cannot
 * drift between them. The edit page's Active/Ended chip composes it too. The
 * one copy is debtByApr() in debt-metrics.ts, which asks only whether a promo
 * has ended, on the as-of date or a later one (Issue #598).
 *
 * `p.amount < 0` belongs to the same question. The action only links a
 * posting that added debt, and a posting later edited into a credit drops out
 * here, the same way one moved to an asset account drops out of the
 * liability-filtered queries around it, rather than being reported as a
 * transfer.
 *
 * `date` is `string | SQL`, as for balanceOn(): a `YYYY-MM-DD` string or an
 * expression such as sql`CURRENT_DATE`.
 *
 * Assumes `balance_transfers` aliased `bt`, joined to its posting in
 * `transactions` aliased `p`.
 */
export function promoActiveOn(date: string | SQL): SQL {
  return sql`(p.amount < 0 AND p.transaction_date <= (${date})::date AND (${date})::date < bt.promo_end_date)`;
}
