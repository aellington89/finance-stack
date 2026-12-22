import { sql, type SQL } from "drizzle-orm";
import { db } from "@/lib/db";

/**
 * The liability terms in force on a date (Issue #597, ADR 0011): for each
 * account with any change on or before it, the latest one. This is the only
 * place that rule is written in SQL; read an account's APR and credit limit
 * through it, never from account_terms rows. The one exception lists the
 * changes themselves, not what's in force: `getLiabilityTerms()`'s history
 * (Issue #608). The change form keeps a copy of the rule over that history,
 * `changeInForceOn()` in components/accounts/liability-terms-view.ts, only to
 * prefill a new change.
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

/** An APR as a percentage and a credit limit in dollars; `null` is not set. */
export interface TermValues {
  apr: number | null;
  creditLimit: number | null;
}

/** One change to an account's terms, in force from `effectiveOn` until the next one. */
export interface LiabilityTermsChange extends TermValues {
  accountTermId: number;
  /** `YYYY-MM-DD`. */
  effectiveOn: string;
}

export interface LiabilityTerms {
  /**
   * `null` when no change is dated on or before the day. A change that clears
   * both values is still in force, with both `null`.
   */
  inForce: TermValues | null;
  /** Every change, newest first. */
  history: LiabilityTermsChange[];
}

const num = (v: string | null): number | null => (v === null ? null : parseFloat(v));

/**
 * An account's terms in force on `today` (`YYYY-MM-DD`) and all its changes,
 * for the edit page's Rates and limits card (Issue #608). termsInForceOn()
 * picks the row in force, and one statement reads both, so a save landing
 * between two reads can't show terms in force that the history doesn't list.
 */
export async function getLiabilityTerms(accountId: number, today: string): Promise<LiabilityTerms> {
  const result = await db.execute<{
    account_term_id: number;
    effective_on: string;
    apr: string | null;
    credit_limit: string | null;
    in_force: boolean;
  }>(sql`
    SELECT h.account_term_id, h.effective_on::text AS effective_on, h.apr, h.credit_limit,
           t.account_id IS NOT NULL AS in_force
    FROM account_terms h
    LEFT JOIN ${termsInForceOn(sql`${today}`)} t
           ON t.account_id = h.account_id AND t.effective_on = h.effective_on
    WHERE h.account_id = ${accountId}
    ORDER BY h.effective_on DESC
  `);

  const current = result.rows.find((r) => r.in_force);
  return {
    inForce: current ? { apr: num(current.apr), creditLimit: num(current.credit_limit) } : null,
    history: result.rows.map((r) => ({
      accountTermId: r.account_term_id,
      effectiveOn: r.effective_on,
      apr: num(r.apr),
      creditLimit: num(r.credit_limit),
    })),
  };
}
