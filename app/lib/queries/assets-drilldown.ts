import { db } from "@/lib/db";
import { sql } from "drizzle-orm";
import { balanceOn, cappedAtToday } from "@/lib/queries/_aggregates";
import { pct } from "@/lib/queries/_percent";
import {
  buildAssetPerformance,
  type AssetPerformanceRow,
} from "@/lib/queries/asset-performance";

// Every query here reads v_account_balances_daily, which decides which accounts
// count, and which of them are assets (ADR 0012). A restricted asset is one, so
// these totals match getCurrentNetWorth().totalAssets, and the liquidity
// breakdown shows it as its own bucket.

export type LiquidityClass =
  | "liquid"
  | "semi_liquid"
  | "illiquid"
  | "restricted"
  | "unclassified";

// ── Types ──────────────────────────────────────────────────────────

export interface AllocationAccountType {
  accountTypeId: number;
  accountTypeName: string;
  value: number;
  percentOfParent: number;
  percentOfTotal: number;
}

export interface AllocationCategory {
  categoryId: number;
  categoryName: string;
  value: number;
  percentOfTotal: number;
  children: AllocationAccountType[];
}

export interface AllocationData {
  totalAssets: number;
  asOf: string;
  byCategory: AllocationCategory[];
}

export interface PerformanceAccount {
  accountId: number;
  accountName: string;
  currentValue: number;
  startValue: number;
  change: number;
  percentChange: number | null;
  percentOfParent: number;
  percentOfTotal: number;
}

export interface PerformanceAccountType {
  accountTypeId: number;
  accountTypeName: string;
  currentValue: number;
  startValue: number;
  change: number;
  percentChange: number | null;
  percentOfParent: number;
  percentOfTotal: number;
  accounts: PerformanceAccount[];
}

export interface PerformanceCategory {
  categoryId: number;
  categoryName: string;
  currentValue: number;
  startValue: number;
  change: number;
  percentChange: number | null;
  percentOfTotal: number;
  accountTypes: PerformanceAccountType[];
}

export interface PerformanceData {
  totalCurrentValue: number;
  totalStartValue: number;
  totalChange: number;
  totalPercentChange: number | null;
  categories: PerformanceCategory[];
}

export interface LiquidityBucket {
  liquidityClass: LiquidityClass;
  value: number;
  percent: number;
}

export interface LiquidityData {
  total: number;
  asOf: string;
  classes: LiquidityBucket[];
}

export interface AssetDecompositionPoint {
  date: string;
  categoryId: number;
  categoryName: string;
  accountTypeId: number;
  accountTypeName: string;
  accountId: number;
  accountName: string;
  liquidityClass: LiquidityClass;
  cumulativeBalance: number;
}

// ── Helpers ────────────────────────────────────────────────────────

const normalizeLiquidity = (raw: string | null): LiquidityClass => {
  if (
    raw === "liquid" ||
    raw === "semi_liquid" ||
    raw === "illiquid" ||
    raw === "restricted"
  ) {
    return raw;
  }
  return "unclassified";
};

// ── Queries ────────────────────────────────────────────────────────

/**
 * Snapshot of asset allocation as of `dateTo`, or today when it's later than
 * that or there's none. Returns nested structure suitable for feeding a treemap
 * (category → account type).
 */
export async function getAssetAllocation(
  dateTo?: string
): Promise<AllocationData> {
  const result = await db.execute(sql`
    SELECT
      b.account_type_category_id AS category_id,
      b.account_type_category AS category_name,
      b.account_type_id,
      b.account_type AS account_type_name,
      MAX(b.balance_date) AS as_of,
      COALESCE(SUM(b.balance), 0) AS value
    FROM v_account_balances_daily b
    WHERE b.is_asset
      AND b.balance_date = ${cappedAtToday(dateTo)}
    GROUP BY
      b.account_type_category_id, b.account_type_category,
      b.account_type_id, b.account_type
    ORDER BY b.account_type_category_id, b.account_type_id
  `);

  type Row = {
    category_id: number;
    category_name: string;
    account_type_id: number;
    account_type_name: string;
    as_of: string | null;
    value: string;
  };

  const rows = result.rows as Row[];

  const catMap = new Map<
    number,
    {
      categoryId: number;
      categoryName: string;
      value: number;
      children: { id: number; name: string; value: number }[];
    }
  >();

  let asOf: string | null = null;

  for (const row of rows) {
    const value = parseFloat(row.value) || 0;
    if (row.as_of && (!asOf || row.as_of > asOf)) {
      asOf = row.as_of;
    }

    let cat = catMap.get(row.category_id);
    if (!cat) {
      cat = {
        categoryId: row.category_id,
        categoryName: row.category_name,
        value: 0,
        children: [],
      };
      catMap.set(row.category_id, cat);
    }
    cat.value += value;
    cat.children.push({
      id: row.account_type_id,
      name: row.account_type_name,
      value,
    });
  }

  const totalAssets = Array.from(catMap.values()).reduce(
    (s, c) => s + c.value,
    0
  );

  const byCategory: AllocationCategory[] = Array.from(catMap.values()).map(
    (cat) => ({
      categoryId: cat.categoryId,
      categoryName: cat.categoryName,
      value: cat.value,
      percentOfTotal: pct(cat.value, totalAssets),
      children: cat.children
        .map((c) => ({
          accountTypeId: c.id,
          accountTypeName: c.name,
          value: c.value,
          percentOfParent: pct(c.value, cat.value),
          percentOfTotal: pct(c.value, totalAssets),
        }))
        .sort((a, b) => b.value - a.value),
    })
  );

  byCategory.sort((a, b) => b.value - a.value);

  return {
    totalAssets,
    asOf: asOf ?? "",
    byCategory,
  };
}

/**
 * Hierarchical period-over-period change (category → type → account) for
 * asset categories only. "Return" is proxied by cumulative_balance delta;
 * the schema does not track cost basis.
 *
 * `% Change` is computed against `|startValue|`, the same rule as
 * getLiabilityPerformance, so its sign always matches `change`: an overdrawn
 * account climbing from -$100 to +$50 reads +150%, not -150%. It is `null`
 * when the start balance is zero (an account opened mid-period), which the
 * table renders as "—". The tree itself is built by buildAssetPerformance
 * (asset-performance.ts), where both cases are unit-tested.
 */
export async function getAssetPerformance(
  dateFrom: string,
  dateTo?: string
): Promise<PerformanceData> {
  // Both, or a range that starts after today would show every asset as gained.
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
    WHERE b.is_asset
      AND b.balance_date IN (${startDate}, ${endDate})
    GROUP BY
      b.account_type_category_id, b.account_type_category,
      b.account_type_id, b.account_type,
      b.account_id, b.account_name
    ORDER BY b.account_type_category_id, b.account_type_id, b.account_id
  `);

  return buildAssetPerformance(result.rows as AssetPerformanceRow[]);
}

/**
 * Buckets asset balances by effective liquidity class, on the same day as
 * getAssetAllocation(). The view gives the account's own class, or else its
 * type's. Accounts with no classification at either level roll up into the
 * "unclassified" bucket.
 */
export async function getLiquidityBreakdown(
  dateTo?: string
): Promise<LiquidityData> {
  const result = await db.execute(sql`
    SELECT
      b.liquidity_class,
      MAX(b.balance_date) AS as_of,
      COALESCE(SUM(b.balance), 0) AS value
    FROM v_account_balances_daily b
    WHERE b.is_asset
      AND b.balance_date = ${cappedAtToday(dateTo)}
    GROUP BY b.liquidity_class
  `);

  type Row = {
    liquidity_class: string | null;
    as_of: string | null;
    value: string;
  };

  const rows = result.rows as Row[];

  const bucketMap = new Map<LiquidityClass, number>();
  let asOf: string | null = null;

  for (const row of rows) {
    const klass = normalizeLiquidity(row.liquidity_class);
    const value = parseFloat(row.value) || 0;
    bucketMap.set(klass, (bucketMap.get(klass) ?? 0) + value);
    if (row.as_of && (!asOf || row.as_of > asOf)) {
      asOf = row.as_of;
    }
  }

  const total = Array.from(bucketMap.values()).reduce((s, v) => s + v, 0);

  const order: LiquidityClass[] = [
    "liquid",
    "semi_liquid",
    "illiquid",
    "restricted",
    "unclassified",
  ];

  const classes: LiquidityBucket[] = order
    .filter((k) => bucketMap.has(k))
    .map((k) => {
      const value = bucketMap.get(k) ?? 0;
      return {
        liquidityClass: k,
        value,
        percent: pct(value, total),
      };
    });

  return {
    total,
    asOf: asOf ?? "",
    classes,
  };
}

/**
 * Daily cumulative balance per account, for the stacked time-series
 * decomposition chart. Assets only.
 */
export async function getAssetTrendDecomposition(
  dateFrom?: string,
  dateTo?: string
): Promise<AssetDecompositionPoint[]> {
  const conditions = [sql`b.is_asset`];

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
      b.liquidity_class,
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
    liquidity_class: string | null;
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
    liquidityClass: normalizeLiquidity(row.liquidity_class),
    cumulativeBalance: parseFloat(row.cumulative_balance) || 0,
  }));
}
