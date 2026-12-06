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
 * A row with no amount is a stop, so a caller that wants the budgets in force
 * filters `amount IS NOT NULL`; a category with no row has never had one.
 * The UNIQUE (transaction_category_id, starts_on) serves the DISTINCT ON.
 */
export function capsInForceOn(date: SQL): SQL {
  return sql`(
    SELECT DISTINCT ON (transaction_category_id)
           transaction_category_id, starts_on, period, amount
    FROM budget_caps
    WHERE starts_on <= ${date}::date
    ORDER BY transaction_category_id, starts_on DESC
  )`;
}
