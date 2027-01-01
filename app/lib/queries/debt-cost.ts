import { cache } from "react";
import { sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { DEBT_ACCRUAL_ROLES } from "@/lib/constants/reporting-roles";
import { cappedAtToday, categoryIdsWithRoles, valueList } from "@/lib/queries/_aggregates";
import { getActiveTransferBalances } from "@/lib/queries/balance-transfers";
import { debtCents } from "@/lib/metrics/balance-transfer-payoff";
import {
  debtByApr,
  effectiveApr,
  summarizeDebtCost,
  summarizeUtilization,
  type CreditUtilization,
  type DebtCostSummary,
  type PromoBalance,
} from "@/lib/metrics/debt-metrics";
import { LIABILITY_NON_CURRENT_CATEGORY_ID } from "@/lib/queries/liability-categories";
import { termsInForceOn } from "@/lib/queries/liability-terms";

// What the debt costs and how much credit is in use (Issue #598): the reads
// behind the Liabilities drilldown's figures. The math is in debt-metrics.ts.

const num = (v: string | null): number | null => (v === null ? null : parseFloat(v));

/**
 * A liability account that counts on the as-of date: its balance, its terms in
 * force, and its loan terms.
 */
export interface DebtPosition {
  accountId: number;
  accountName: string;
  /** Current or non-current liability: an account_type_category_id. */
  categoryId: number;
  /** Ledger sign: negative is owed, positive is a card in credit. */
  balance: number;
  /** A percentage; `null` is not set. */
  statedApr: number | null;
  /** In dollars; `null` is not set. */
  creditLimit: number | null;
  /** What a loan borrowed, in dollars; `null` is not set. */
  originalPrincipal: number | null;
  /** `YYYY-MM-DD`; `null` is not set. */
  maturityDate: string | null;
  /** `YYYY-MM-DD`, the same on every row. From Postgres, so "today" is its own. */
  asOf: string;
}

/**
 * Every liability account that counts on `dateTo`, by account id, or today when
 * it's later than that or there's none. v_account_balances_daily decides which
 * do (ADR 0012): an account counts from its opened date until its closed date,
 * and on a day with no stored balance since its last one, at that one.
 *
 * Its rows can start after the account's opened date: a new card gets its first
 * with its first transaction, or the first time the dashboard loads. Before that
 * it isn't listed, and nor is its limit, so a page awaits ensureTodayBalances()
 * first.
 *
 * One statement reads the balances and the terms, so the two are always as of
 * the same day. The loan terms are fixed (Issue #600), so they don't depend on
 * it.
 *
 * React's `cache` shares one run between the figures that need it within a
 * request. As with getActiveTransferBalances(), callers pass `dateTo` even when
 * it is undefined, since `f()` and `f(undefined)` would be two entries.
 */
export const getDebtPositions = cache(
  async (dateTo: string | undefined): Promise<DebtPosition[]> => {
    const asOf = cappedAtToday(dateTo);
    const result = await db.execute<{
      account_id: number;
      account_name: string;
      category_id: number;
      balance: string;
      apr: string | null;
      credit_limit: string | null;
      original_principal: string | null;
      maturity_date: string | null;
      as_of: string;
    }>(sql`
      SELECT
        b.account_id,
        b.account_name,
        b.account_type_category_id AS category_id,
        b.balance,
        t.apr,
        t.credit_limit,
        a.original_principal,
        a.maturity_date::text AS maturity_date,
        b.balance_date::text AS as_of
      FROM v_account_balances_daily b
      JOIN accounts a ON a.account_id = b.account_id
      LEFT JOIN ${termsInForceOn(asOf)} t ON t.account_id = b.account_id
      WHERE b.is_liability AND b.balance_date = ${asOf}
      ORDER BY b.account_id
    `);

    return result.rows.map((r) => ({
      accountId: r.account_id,
      accountName: r.account_name,
      categoryId: r.category_id,
      balance: parseFloat(r.balance),
      statedApr: num(r.apr),
      creditLimit: num(r.credit_limit),
      originalPrincipal: num(r.original_principal),
      maturityDate: r.maturity_date,
      asOf: r.as_of,
    }));
  }
);

/**
 * The rate the interest charged from `dateFrom` through `asOf` implies, by
 * account id: a percent, unrounded. An account that has none, by
 * effectiveApr(), has no entry.
 *
 * Interest is what Debt Service counts for the same range, the rows whose
 * category has an accrual role, less any on a day the account doesn't count,
 * such as one before its opened date. The average and the days come from the
 * days it counts in the range, one row each, so an account opened partway
 * through is judged on its own days. A day in credit counts as nothing owed, in
 * the average and in the days owed.
 */
async function getEffectiveAprs(
  accountIds: number[],
  dateFrom: string,
  asOf: string
): Promise<Map<number, number>> {
  // HAVING leaves out an account with no interest, which has no rate. The
  // interest is added up by day first, so that a day has one row in the average.
  const result = await db.execute<{
    account_id: number;
    interest: string;
    average_owed: string;
    days: number;
    days_owed: number;
  }>(sql`
    SELECT
      b.account_id,
      SUM(i.interest) AS interest,
      AVG(GREATEST(0, -b.balance)) AS average_owed,
      MAX(b.balance_date) - MIN(b.balance_date) + 1 AS days,
      (COUNT(*) FILTER (WHERE b.balance < 0))::int AS days_owed
    FROM v_account_balances_daily b
    LEFT JOIN (
      SELECT t.account_id, t.transaction_date, SUM(-t.amount) AS interest
      FROM transactions t
      WHERE t.account_id IN (${valueList(accountIds)})
        AND t.transaction_date BETWEEN ${dateFrom}::date AND ${asOf}::date
        AND t.transaction_category_id IN (${categoryIdsWithRoles(DEBT_ACCRUAL_ROLES)})
      GROUP BY t.account_id, t.transaction_date
    ) i ON i.account_id = b.account_id AND i.transaction_date = b.balance_date
    WHERE b.account_id IN (${valueList(accountIds)})
      AND b.balance_date BETWEEN ${dateFrom}::date AND ${asOf}::date
    GROUP BY b.account_id
    HAVING COUNT(i.interest) > 0
  `);

  const aprs = new Map<number, number>();
  for (const row of result.rows) {
    const apr = effectiveApr({
      interest: parseFloat(row.interest),
      averageOwed: parseFloat(row.average_owed),
      days: row.days,
      daysOwed: row.days_owed,
    });
    if (apr !== null) aprs.set(row.account_id, apr);
  }
  return aprs;
}

export interface DebtCost extends DebtCostSummary {
  /**
   * Every account getDebtPositions() lists, in its order. A `null` stated APR
   * is not set. The effective one is unrounded, and `null` when the range holds
   * too few days with something owed, or no interest. Either can be there alone.
   */
  accounts: { accountId: number; statedApr: number | null; effectiveApr: number | null }[];
}

/**
 * What the debt costs on `dateTo` (or today): the weighted APR, the monthly
 * interest, and the debt by APR band, over the accounts getDebtPositions()
 * lists. What is left on a balance transfer counts at its promo APR, by
 * debtByApr(). Only the accounts' effective APRs look at the whole range, from
 * `dateFrom`.
 *
 * `null` when no account listed by getDebtPositions() has a stated APR, so also
 * when none counts on `dateTo`. An active promo has an APR, but without
 * a stated one it isn't enough: a tab with no terms recorded stays as it was.
 *
 * With no `dateTo`, or one after today, the positions and the transfers each
 * read CURRENT_DATE, so a load across midnight UTC can mix two days, as the tab's
 * other queries can. Issue #598 accepts that.
 */
export async function getDebtCost(
  dateFrom: string,
  dateTo: string | undefined
): Promise<DebtCost | null> {
  const positions = await getDebtPositions(dateTo);
  if (positions.every((p) => p.statedApr === null)) return null;

  const [{ transfers }, effectiveAprs] = await Promise.all([
    getActiveTransferBalances(dateTo),
    // The as-of date the positions were read on, so both end on the same day.
    getEffectiveAprs(
      positions.map((p) => p.accountId),
      dateFrom,
      positions[0].asOf
    ),
  ]);

  // Each card's transfers come in payoff order, which debtByApr() needs.
  const promosByAccount = new Map<number, PromoBalance[]>();
  for (const { accountId, owed, promoApr, promoEndDate } of transfers) {
    const promos = promosByAccount.get(accountId) ?? [];
    promos.push({ owed, apr: promoApr, endDate: promoEndDate });
    promosByAccount.set(accountId, promos);
  }

  const portions = positions.flatMap(({ accountId, balance, statedApr, asOf }) =>
    debtByApr(
      {
        owed: debtCents(balance) / 100,
        statedApr,
        promos: promosByAccount.get(accountId) ?? [],
      },
      asOf
    )
  );
  return {
    ...summarizeDebtCost(portions),
    accounts: positions.map(({ accountId, statedApr }) => ({
      accountId,
      statedApr,
      effectiveApr: effectiveAprs.get(accountId) ?? null,
    })),
  };
}

/**
 * How much credit is in use on `dateTo` (or today): each account's debt against
 * its limit, over the accounts getDebtPositions() lists that have one, and the
 * overall figures, which leave long-term accounts out.
 *
 * `null` when none of those accounts has a limit, so also when none counts on
 * `dateTo`. It runs no query beyond getDebtPositions(), which it shares with
 * getDebtCost().
 */
export async function getCreditUtilization(
  dateTo: string | undefined
): Promise<CreditUtilization | null> {
  const lines = (await getDebtPositions(dateTo)).flatMap(
    ({ accountId, accountName, categoryId, balance, creditLimit }) =>
      creditLimit === null
        ? []
        : [
            {
              accountId,
              accountName,
              longTerm: categoryId === LIABILITY_NON_CURRENT_CATEGORY_ID,
              owed: debtCents(balance) / 100,
              limit: creditLimit,
            },
          ]
  );
  return lines.length > 0 ? summarizeUtilization(lines) : null;
}
