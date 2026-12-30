import { db } from "@/lib/db";
import { sql, type SQL } from "drizzle-orm";

export interface TimeSeriesPoint {
  date: string;
  totalAssets: number;
  totalLiabilities: number;
  netWorth: number;
}

export interface NetWorthSummary {
  totalAssets: number;
  totalLiabilities: number;
  netWorth: number;
}

export async function getCurrentNetWorth(): Promise<NetWorthSummary> {
  // The view decides which accounts count, and toward which total (ADR 0012).
  const result = await db.execute(sql`
    SELECT total_assets, total_liabilities, net_worth
    FROM v_net_worth_daily
    WHERE balance_date = CURRENT_DATE
  `);

  const row = (result.rows as { total_assets: string; total_liabilities: string; net_worth: string }[])[0];

  return {
    totalAssets: parseFloat(row?.total_assets) || 0,
    totalLiabilities: parseFloat(row?.total_liabilities) || 0,
    netWorth: parseFloat(row?.net_worth) || 0,
  };
}

export async function getNetWorthTimeSeries(
  dateFrom?: string,
  dateTo?: string
): Promise<TimeSeriesPoint[]> {
  const conditions: SQL[] = [];

  if (dateFrom) {
    conditions.push(sql`balance_date >= ${dateFrom}`);
  }
  if (dateTo) {
    conditions.push(sql`balance_date <= ${dateTo}`);
  }

  const whereClause =
    conditions.length > 0
      ? sql`WHERE ${sql.join(conditions, sql` AND `)}`
      : sql``;

  const result = await db.execute(sql`
    SELECT balance_date AS date, total_assets, total_liabilities, net_worth
    FROM v_net_worth_daily
    ${whereClause}
    ORDER BY balance_date ASC
  `);

  return (result.rows as { date: string; total_assets: string; total_liabilities: string; net_worth: string }[]).map(
    (row) => ({
      date: row.date,
      totalAssets: parseFloat(row.total_assets) || 0,
      totalLiabilities: parseFloat(row.total_liabilities) || 0,
      netWorth: parseFloat(row.net_worth) || 0,
    })
  );
}
