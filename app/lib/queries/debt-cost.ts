import { cache } from "react";
import { sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { DEBT_ACCRUAL_ROLES } from "@/lib/constants/reporting-roles";
import { balanceRowPerAccount, categoryIdsWithRoles, valueList } from "@/lib/queries/_aggregates";
import { getActiveTransferBalances } from "@/lib/queries/balance-transfers";
import { debtCents } from "@/lib/queries/balance-transfer-payoff";
import {
  debtByApr,
  effectiveApr,
  summarizeDebtCost,
  summarizeUtilization,
  type CreditUtilization,
  type DebtCostSummary,
  type PromoBalance,
} from "@/lib/queries/debt-metrics";
import {
  LIABILITY_CATEGORY_IDS,
  LIABILITY_NON_CURRENT_CATEGORY_ID,
} from "@/lib/queries/liability-categories";
import { termsInForceOn } from "@/lib/queries/liability-terms";

// What the debt costs and how much credit is in use (Issue #598): the reads
// behind the Liabilities drilldown's figures. The math is in debt-metrics.ts.

const LIABILITY_IDS = valueList(LIABILITY_CATEGORY_IDS);

const num = (v: string | null): number | null => (v === null ? null : parseFloat(v));

/** An open liability account on the as-of date: its balance and its terms in force. */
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
  /** `YYYY-MM-DD`, the same on every row. From Postgres, so "today" is its own. */
  asOf: string;
}

/**
 * Every liability account open on `dateTo` (or today) that has a balance to
 * read, by account id. With `dateTo`, that is a balance row on that very day, so
 * a range that ends in the future lists no accounts. Nor does one that ends today
 * list an account that ensureTodayBalances() hasn't carried forward to today yet,
 * nor a past one an account with no row on its last day, such as one that closed
 * before the dashboard next loaded. Without `dateTo`, the account's latest row
 * counts, whatever its day. An empty list can therefore mean "no balances on that
 * day", not only "no open liabilities". A page awaits ensureTodayBalances() first.
 *
 * The rows can start after the account's opened date: a new card gets its first
 * with its first transaction, or the first time the dashboard loads. Before that
 * it isn't listed, and nor is its limit.
 *
 * One statement reads the balances and the terms, so the two are always as of
 * the same day. React's `cache` shares one run between the figures that need
 * it within a request. As with getActiveTransferBalances(), callers pass
 * `dateTo` even when it is undefined, since `f()` and `f(undefined)` would be
 * two entries.
 */
export const getDebtPositions = cache(
  async (dateTo: string | undefined): Promise<DebtPosition[]> => {
    const asOfExpr = dateTo ? sql`${dateTo}::date` : sql`CURRENT_DATE`;

    // The closed-account filter matters with and without a `dateTo`. Closing an
    // account doesn't rebuild its balances, so its rows can run past its closed
    // date, and without a `dateTo` its latest row counts, however old.
    const result = await db.execute<{
      account_id: number;
      account_name: string;
      category_id: number;
      balance: string;
      apr: string | null;
      credit_limit: string | null;
      as_of: string;
    }>(sql`
      SELECT
        a.account_id,
        a.account_name,
        at.account_type_category_id AS category_id,
        abh.cumulative_balance AS balance,
        t.apr,
        t.credit_limit,
        (${asOfExpr})::text AS as_of
      FROM accounts a
      JOIN account_types at ON at.account_type_id = a.account_type_id
      ${balanceRowPerAccount(dateTo)}
      LEFT JOIN ${termsInForceOn(asOfExpr)} t ON t.account_id = a.account_id
      WHERE at.account_type_category_id IN (${LIABILITY_IDS})
        AND (a.closed_date IS NULL OR a.closed_date > ${asOfExpr})
      ORDER BY a.account_id
    `);

    return result.rows.map((r) => ({
      accountId: r.account_id,
      accountName: r.account_name,
      categoryId: r.category_id,
      balance: parseFloat(r.balance),
      statedApr: num(r.apr),
      creditLimit: num(r.credit_limit),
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
 * category has an accrual role, less any on a day with no balance row. An
 * account has none before its opened date, though it can have transactions
 * then. The average and the days come from the balance rows in the range, one
 * per day, so an account opened partway through is judged on its own days. A
 * day in credit counts as nothing owed, in the average and in the days owed.
 */
async function getEffectiveAprs(
  accountIds: number[],
  dateFrom: string,
  asOf: string
): Promise<Map<number, number>> {
  // The join leaves out an account with no interest, which has no rate.
  const result = await db.execute<{
    account_id: number;
    interest: string;
    average_owed: string;
    days: number;
    days_owed: number;
  }>(sql`
    SELECT
      abh.account_id,
      i.interest,
      AVG(GREATEST(0, -abh.cumulative_balance)) AS average_owed,
      MAX(abh.balance_date) - MIN(abh.balance_date) + 1 AS days,
      (COUNT(*) FILTER (WHERE abh.cumulative_balance < 0))::int AS days_owed
    FROM account_balance_history abh
    JOIN (
      SELECT t.account_id, SUM(-t.amount) AS interest
      FROM transactions t
      JOIN account_balance_history b
        ON b.account_id = t.account_id AND b.balance_date = t.transaction_date
      WHERE t.account_id IN (${valueList(accountIds)})
        AND t.transaction_date BETWEEN ${dateFrom}::date AND ${asOf}::date
        AND t.transaction_category_id IN (${categoryIdsWithRoles(DEBT_ACCRUAL_ROLES)})
      GROUP BY t.account_id
    ) i ON i.account_id = abh.account_id
    WHERE abh.balance_date BETWEEN ${dateFrom}::date AND ${asOf}::date
    GROUP BY abh.account_id, i.interest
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
 * when none has a balance on `dateTo`. An active promo has an APR, but without
 * a stated one it isn't enough: a tab with no terms recorded stays as it was.
 *
 * With no `dateTo`, the positions and the transfers each read CURRENT_DATE, so
 * a load across midnight UTC can mix two days, as the tab's other queries can.
 * Issue #598 accepts that.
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
 * `null` when none of those accounts has a limit, so also when none has a
 * balance on `dateTo`. It runs no query beyond getDebtPositions(), which it
 * shares with getDebtCost().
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
