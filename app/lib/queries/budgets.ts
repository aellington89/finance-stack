import { sql, type SQL } from "drizzle-orm";

/**
 * The budget caps in force on a date (Issue #542, ADR 0008): for each category
 * with any change on or before it, the latest one. This is the only place that
 * rule is written; read budgets through it, never from budget_caps rows.
 *
 * Returns a parenthesized subquery with the columns `transaction_category_id`,
 * `starts_on`, `period` and `amount`, for the caller to alias:
 *
 *   FROM ${capsInForceOn(sql`CURRENT_DATE`)} c WHERE c.amount IS NOT NULL
 *
 * The date may be any expression: it's cast as a whole, so
 * `date_trunc('month', CURRENT_DATE)::date - 1` needs no parentheses.
 *
 * A row with no amount is a stop, so a caller that wants the budgets in force
 * filters `amount IS NOT NULL`; a category with no row has never had one.
 * The rows come in no useful order, so a caller orders its own.
 *
 * Both sort keys run DESC so that a backward scan of the UNIQUE
 * (transaction_category_id, starts_on) serves the DISTINCT ON with no sort;
 * mixed directions would add one.
 */
export function capsInForceOn(date: SQL): SQL {
  return sql`(
    SELECT DISTINCT ON (transaction_category_id)
           transaction_category_id, starts_on, period, amount
    FROM budget_caps
    WHERE starts_on <= (${date})::date
    ORDER BY transaction_category_id DESC, starts_on DESC
  )`;
}
