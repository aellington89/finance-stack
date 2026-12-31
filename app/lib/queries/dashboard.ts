import { db } from "@/lib/db";
import { sql, type SQL } from "drizzle-orm";
import { cappedAtToday } from "@/lib/queries/_aggregates";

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

/**
 * The totals on a range's last day, and that day: `dateTo`, or today when it's
 * later than that or there's none.
 *
 * All zero on a day when no account counts. v_net_worth_daily has no row then,
 * so the last point of getNetWorthTimeSeries() can be an earlier day's.
 */
export async function getNetWorthAsOf(dateTo?: string): Promise<TimeSeriesPoint> {
  // The view decides which accounts count, and toward which total (ADR 0012).
  const lastDay = cappedAtToday(dateTo);
  const result = await db.execute(sql`
    SELECT ${lastDay}::text AS date, n.total_assets, n.total_liabilities, n.net_worth
    FROM (VALUES (1)) one_row
    LEFT JOIN v_net_worth_daily n ON n.balance_date = ${lastDay}
  `);

  const row = (
    result.rows as {
      date: string;
      total_assets: string | null;
      total_liabilities: string | null;
      net_worth: string | null;
    }[]
  )[0];

  return {
    date: row.date,
    totalAssets: parseFloat(row.total_assets ?? "0"),
    totalLiabilities: parseFloat(row.total_liabilities ?? "0"),
    netWorth: parseFloat(row.net_worth ?? "0"),
  };
}

/** Today's totals. */
export async function getCurrentNetWorth(): Promise<NetWorthSummary> {
  const { totalAssets, totalLiabilities, netWorth } = await getNetWorthAsOf();
  return { totalAssets, totalLiabilities, netWorth };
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
