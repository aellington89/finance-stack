import { db } from "@/lib/db";
import { sql } from "drizzle-orm";
import { balanceOn, cappedAtToday } from "@/lib/queries/_aggregates";
import {
  buildNetWorthDrivers,
  type NetWorthDriverRow,
} from "@/lib/metrics/net-worth-drivers";

// ── Types ──────────────────────────────────────────────────────────

export interface WaterfallCategory {
  categoryId: number;
  categoryName: string;
  startBalance: number;
  endBalance: number;
  change: number;
}

export interface WaterfallData {
  startNetWorth: number;
  endNetWorth: number;
  categories: WaterfallCategory[];
}

export interface DriverAccount {
  accountId: number;
  accountName: string;
  change: number;
  percentOfParent: number;
  percentOfTotal: number;
}

export interface DriverAccountType {
  accountTypeId: number;
  accountTypeName: string;
  change: number;
  percentOfParent: number;
  percentOfTotal: number;
  accounts: DriverAccount[];
}

export interface DriverCategory {
  categoryId: number;
  categoryName: string;
  change: number;
  percentOfTotal: number;
  accountTypes: DriverAccountType[];
}

export interface DriversData {
  totalChange: number;
  categories: DriverCategory[];
}

export interface DecompositionPoint {
  date: string;
  categoryId: number;
  categoryName: string;
  accountTypeId: number;
  accountTypeName: string;
  accountId: number;
  accountName: string;
  cumulativeBalance: number;
}

// ── Queries ────────────────────────────────────────────────────────

/**
 * Compares cumulative balances at the start and end of a period,
 * grouped by account type category. Returns the per-category change
 * and overall start/end net worth.
 */
export async function getNetWorthWaterfall(
  dateFrom: string,
  dateTo?: string
): Promise<WaterfallData> {
  // Both, or a range that starts after today would show all of net worth as change.
  const startDate = cappedAtToday(dateFrom);
  const endDate = cappedAtToday(dateTo);

  const result = await db.execute(sql`
    SELECT
      b.account_type_category_id AS category_id,
      b.account_type_category AS category_name,
      ${balanceOn(startDate, "start_balance")},
      ${balanceOn(endDate, "end_balance")}
    FROM v_account_balances_daily b
    WHERE b.in_net_worth
      AND b.balance_date IN (${startDate}, ${endDate})
    GROUP BY b.account_type_category_id, b.account_type_category
    ORDER BY b.account_type_category_id
  `);

  type Row = {
    category_id: number;
    category_name: string;
    start_balance: string;
    end_balance: string;
  };

  const rows = result.rows as Row[];

  const categories: WaterfallCategory[] = rows.map((row) => {
    const startBalance = parseFloat(row.start_balance) || 0;
    const endBalance = parseFloat(row.end_balance) || 0;
    return {
      categoryId: row.category_id,
      categoryName: row.category_name,
      startBalance,
      endBalance,
      change: endBalance - startBalance,
    };
  });

  const startNetWorth = categories.reduce((sum, c) => sum + c.startBalance, 0);
  const endNetWorth = categories.reduce((sum, c) => sum + c.endBalance, 0);

  return { startNetWorth, endNetWorth, categories };
}

/**
 * Returns the same per-category change data as the waterfall, plus
 * a percent-impact column showing each category's share of the total
 * net worth change. The category → type → account tree is built by
 * buildNetWorthDrivers (net-worth-drivers.ts), where it is unit-tested.
 */
export async function getNetWorthDrivers(
  dateFrom: string,
  dateTo?: string
): Promise<DriversData> {
  // Both, or a range that starts after today would show all of net worth as change.
  const startDate = cappedAtToday(dateFrom);
  const endDate = cappedAtToday(dateTo);

  const result = await db.execute(sql`
    SELECT
      b.account_type_category_id AS category_id,
      b.account_type_category AS category_name,
      b.account_type_id,
      b.account_type AS account_type_name,
      b.account_id,
      b.account_name,
      ${balanceOn(startDate, "start_balance")},
      ${balanceOn(endDate, "end_balance")}
    FROM v_account_balances_daily b
    WHERE b.in_net_worth
      AND b.balance_date IN (${startDate}, ${endDate})
    GROUP BY
      b.account_type_category_id, b.account_type_category,
      b.account_type_id, b.account_type,
      b.account_id, b.account_name
    ORDER BY b.account_type_category_id, b.account_type_id, b.account_id
  `);

  return buildNetWorthDrivers(result.rows as NetWorthDriverRow[]);
}

/**
 * Returns daily cumulative balances broken down by both account type
 * category and individual account, for the trend decomposition chart.
 */
export async function getNetWorthTrendDecomposition(
  dateFrom?: string,
  dateTo?: string
): Promise<DecompositionPoint[]> {
  const conditions = [sql`b.in_net_worth`];

  if (dateFrom) {
    conditions.push(sql`b.balance_date >= ${dateFrom}`);
  }
  if (dateTo) {
    conditions.push(sql`b.balance_date <= ${dateTo}`);
  }

  const whereClause = sql`WHERE ${sql.join(conditions, sql` AND `)}`;

  const result = await db.execute(sql`
    SELECT
      b.balance_date AS date,
      b.account_type_category_id AS category_id,
      b.account_type_category AS category_name,
      b.account_type_id,
      b.account_type AS account_type_name,
      b.account_id,
      b.account_name,
      b.balance AS cumulative_balance
    FROM v_account_balances_daily b
    ${whereClause}
    ORDER BY b.balance_date ASC, b.account_type_category_id, b.account_id
  `);

  type Row = {
    date: string;
    category_id: number;
    category_name: string;
    account_type_id: number;
    account_type_name: string;
    account_id: number;
    account_name: string;
    cumulative_balance: string;
  };

  return (result.rows as Row[]).map((row) => ({
    date: row.date,
    categoryId: row.category_id,
    categoryName: row.category_name,
    accountTypeId: row.account_type_id,
    accountTypeName: row.account_type_name,
    accountId: row.account_id,
    accountName: row.account_name,
    cumulativeBalance: parseFloat(row.cumulative_balance) || 0,
  }));
}
