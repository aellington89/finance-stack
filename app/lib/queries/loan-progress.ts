import { sql } from "drizzle-orm";
import { db } from "@/lib/db";
import type { LoanFacts } from "@/lib/metrics/loan-progress";
import { valueList } from "@/lib/queries/_aggregates";

// What a loan's balances say about its payments (Issue #600), for the
// Liabilities drilldown's Loan progress card. The math is in
// lib/metrics/loan-progress.ts.

/** The facts about a loan that come from its daily balances, as of one day. */
export interface LoanHistory
  extends Pick<LoanFacts, "owingSince" | "firstFellOn" | "startBalance"> {
  /**
   * Whether it has owed anything by that day. A loan that never has isn't paid
   * off: it hasn't started.
   */
  everOwed: boolean;
}

/**
 * Each loan's history through `asOf` (`YYYY-MM-DD`), by account id. A loan with
 * no balance by then has no entry. Pass the `asOf` of the positions it goes with
 * (getDebtPositions()), so both are as of the same day.
 *
 * Owing starts again after a day when nothing was owed, and only a fall since
 * then counts. Balances are daily, so a charge and a payment on one day count as
 * their sum. The start balance is from the day loanPace() counts its days from.
 *
 * With no loans, it runs no query.
 */
export async function getLoanHistory(
  accountIds: readonly number[],
  asOf: string
): Promise<Map<number, LoanHistory>> {
  if (accountIds.length === 0) return new Map();

  // Balances keep the ledger's sign, so the debt falls when the balance rises.
  const result = await db.execute<{
    account_id: number;
    ever_owed: boolean;
    owing_since: string | null;
    first_fell_on: string | null;
    start_balance: string | null;
  }>(sql`
    SELECT
      d.account_id,
      BOOL_OR(d.balance < 0) AS ever_owed,
      (MIN(d.balance_date) FILTER (WHERE d.owing))::text AS owing_since,
      (MIN(d.balance_date) FILTER (WHERE d.owing AND d.balance > d.previous))::text AS first_fell_on,
      MAX(d.balance) FILTER (
        WHERE d.balance_date = (${asOf}::date - INTERVAL '3 months')::date
      ) AS start_balance
    FROM (
      SELECT
        b.account_id,
        b.balance_date,
        b.balance,
        LAG(b.balance) OVER (PARTITION BY b.account_id ORDER BY b.balance_date) AS previous,
        -- After the last day when nothing was owed, if there was one.
        b.balance_date > COALESCE(
          MAX(b.balance_date) FILTER (WHERE b.balance >= 0) OVER (PARTITION BY b.account_id),
          '-infinity'
        ) AS owing
      FROM v_account_balances_daily b
      WHERE b.account_id IN (${valueList(accountIds)}) AND b.balance_date <= ${asOf}::date
    ) d
    GROUP BY d.account_id
  `);

  return new Map(
    result.rows.map((r) => [
      r.account_id,
      {
        everOwed: r.ever_owed,
        owingSince: r.owing_since,
        firstFellOn: r.first_fell_on,
        startBalance: r.start_balance === null ? null : parseFloat(r.start_balance),
      },
    ])
  );
}
