import { sql, type SQL } from "drizzle-orm";

/**
 * The liability terms in force on a date (Issue #597, ADR 0011): for each
 * account with any change on or before it, the latest one. This is the only
 * place that rule is written; read an account's APR and credit limit through
 * it, never from account_terms rows.
 *
 * Returns a parenthesized subquery with the columns `account_id`,
 * `effective_on`, `apr` and `credit_limit`, for the caller to alias:
 *
 *   FROM ${termsInForceOn(sql`CURRENT_DATE`)} t WHERE t.apr IS NOT NULL
 *
 * The date may be any expression: it's cast as a whole, so
 * `date_trunc('month', CURRENT_DATE::timestamp)::date - 1` needs no parentheses.
 *
 * An account with no row has no terms on that date. A NULL `apr` or
 * `credit_limit` means that term is not set from the row's date, not that an
 * earlier value carries on, so a caller never reaches past the row it gets.
 * The rows come in no useful order, so a caller orders its own.
 *
 * Both sort keys run DESC so that a backward scan of the UNIQUE
 * (account_id, effective_on) serves the DISTINCT ON with no sort; mixed
 * directions would add one.
 */
export function termsInForceOn(date: SQL): SQL {
  return sql`(
    SELECT DISTINCT ON (account_id)
           account_id, effective_on, apr, credit_limit
    FROM account_terms
    WHERE effective_on <= (${date})::date
    ORDER BY account_id DESC, effective_on DESC
  )`;
}
