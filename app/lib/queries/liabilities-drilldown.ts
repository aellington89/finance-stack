import { db } from "@/lib/db";
import { sql } from "drizzle-orm";
import {
  LIABILITY_CATEGORY_IDS,
  LIABILITY_CURRENT_CATEGORY_ID,
  LIABILITY_NON_CURRENT_CATEGORY_ID,
} from "@/lib/queries/liability-categories";
import {
  DEBT_ACCRUAL_ROLES,
  DEBT_PAYMENT_ROLES,
  DEBT_SERVICE_ROLES,
} from "@/lib/constants/reporting-roles";
import {
  balanceOn,
  cappedAtToday,
  categoryIdsWithRoles,
  valueList,
} from "@/lib/queries/_aggregates";
import { pct, percentChange } from "@/lib/metrics/_percent";
import { getActiveTransferBalances } from "@/lib/queries/balance-transfers";
import {
  promoBadgeByAccount,
  promoBalanceByType,
} from "@/lib/metrics/balance-transfer-payoff";

// Every balance here comes from v_account_balances_daily, which decides which
// accounts count, and which of them are liabilities (ADR 0012), so the totals
// match getCurrentNetWorth().totalLiabilities.
//
// Sign convention: liability balances are stored as negative numbers in
// account_balance_history. We preserve that sign throughout — this module
// returns raw cumulative_balance values (negative for outstanding debt).
// Transaction sums also preserve their natural sign on the liability side:
// payments are positive (paydown moves balance toward zero), interest accruals
// are negative (added debt moves balance further from zero).

// account_type_categories ids. These stay pinned by id, and legitimately so:
// that table ships with the application, identical on every install, which the
// seed-data taxonomy in docs/database.md calls app-owned reference data rather
// than the defect the transaction_categories pins were. The ids
// decide which transactions count below, and the view's is_liability which
// balances do.
const LIABILITY_IDS = valueList(LIABILITY_CATEGORY_IDS);

// Which categories count as debt activity is now the user's answer, not the
// codebase's: these resolve against transaction_categories.reporting_role at
// query time (issue #111). Before that this module held three lists of literal
// transaction_category_id values, so a category the user added was silently
// excluded from every total below and a fresh install reported zeros.
const PAYMENT_CATEGORIES = categoryIdsWithRoles(DEBT_PAYMENT_ROLES);
const INTEREST_CATEGORIES = categoryIdsWithRoles(DEBT_ACCRUAL_ROLES);
const DEBT_SERVICE_CATEGORIES = categoryIdsWithRoles(DEBT_SERVICE_ROLES);

// ── Types ──────────────────────────────────────────────────────────

export interface AllocationAccountType {
  accountTypeId: number;
  accountTypeName: string;
  value: number;
  percentOfParent: number;
  percentOfTotal: number;
  /**
   * Set only for a type with balance left on a balance transfer active on the
   * as-of date (Issues #417 and #427). `promoValue` is what is left on those
   * transfers, raw sign, and the debt-mix tiles split the type on it, so the
   * rest of its cards' debt, purchases included, stays revolving. Absent
   * otherwise, including for a type whose transfers are all paid off, so every
   * other type's shape is unchanged.
   */
  hasActivePromo?: true;
  promoValue?: number;
}

export interface AllocationCategory {
  categoryId: number;
  categoryName: string;
  value: number;
  percentOfTotal: number;
  children: AllocationAccountType[];
}

export interface LiabilityAllocationData {
  totalLiabilities: number;
  currentLiabilities: number;
  nonCurrentLiabilities: number;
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
  /**
   * The account's earliest-ending balance transfer active on the period's end
   * date that still has a balance, for the "‹apr›% until ‹date›" badge (Issues
   * #417 and #427). Absent when none is, including when every active transfer
   * on the account is paid off.
   */
  activePromo?: { apr: number; endDate: string };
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

export interface LiabilityPerformanceData {
  totalCurrentValue: number;
  totalStartValue: number;
  totalChange: number;
  totalPercentChange: number | null;
  categories: PerformanceCategory[];
}

export interface LiabilityDecompositionPoint {
  date: string;
  categoryId: number;
  categoryName: string;
  accountTypeId: number;
  accountTypeName: string;
  accountId: number;
  accountName: string;
  cumulativeBalance: number;
}

export interface DebtServiceAccount {
  accountId: number;
  accountName: string;
  totalPayments: number;
  interestAccrued: number;
  principalPaid: number;
}

export interface DebtServiceAccountType {
  accountTypeId: number;
  accountTypeName: string;
  totalPayments: number;
  interestAccrued: number;
  principalPaid: number;
  accounts: DebtServiceAccount[];
}

export interface DebtServiceCategory {
  categoryId: number;
  categoryName: string;
  totalPayments: number;
  interestAccrued: number;
  principalPaid: number;
  accountTypes: DebtServiceAccountType[];
}

export interface DebtServiceData {
  totalPayments: number;
  interestAccrued: number;
  principalPaid: number;
  categories: DebtServiceCategory[];
}

export interface DebtWaterfallData {
  startBalance: number;
  endBalance: number;
  payments: number;
  interestAccrued: number;
  other: number;
}

// ── Queries ────────────────────────────────────────────────────────

/**
 * Snapshot of liability allocation as of `dateTo`, or today when it's later than
 * that or there's none. Returns nested structure (category → account type)
 * suitable for a treemap. Values are negative magnitudes (raw balances).
 */
export async function getLiabilityAllocation(
  dateTo?: string
): Promise<LiabilityAllocationData> {
  // The promo split is what is left on each active transfer, which only a
  // replay of the card's balance history can say (Issue #427). On the
  // drilldown, the tracker and the badge read the same request-cached run.
  const [result, { transfers }] = await Promise.all([
    db.execute(sql`
    SELECT
      b.account_type_category_id AS category_id,
      b.account_type_category AS category_name,
      b.account_type_id,
      b.account_type AS account_type_name,
      MAX(b.balance_date) AS as_of,
      COALESCE(SUM(b.balance), 0) AS value
    FROM v_account_balances_daily b
    WHERE b.is_liability
      AND b.balance_date = ${cappedAtToday(dateTo)}
    GROUP BY
      b.account_type_category_id, b.account_type_category,
      b.account_type_id, b.account_type
    ORDER BY b.account_type_category_id, b.account_type_id
  `),
    getActiveTransferBalances(dateTo),
  ]);

  type Row = {
    category_id: number;
    category_name: string;
    account_type_id: number;
    account_type_name: string;
    as_of: string | null;
    value: string;
  };

  const rows = result.rows as Row[];
  const promoByType = promoBalanceByType(transfers);

  const catMap = new Map<
    number,
    {
      categoryId: number;
      categoryName: string;
      value: number;
      children: {
        id: number;
        name: string;
        value: number;
        promoValue: number | null;
      }[];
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
      promoValue: promoByType.get(row.account_type_id) ?? null,
    });
  }

  const totalLiabilities = Array.from(catMap.values()).reduce(
    (s, c) => s + c.value,
    0
  );
  const currentLiabilities = catMap.get(LIABILITY_CURRENT_CATEGORY_ID)?.value ?? 0;
  const nonCurrentLiabilities =
    catMap.get(LIABILITY_NON_CURRENT_CATEGORY_ID)?.value ?? 0;

  // Most-negative first (largest debt by magnitude).
  const byCategory: AllocationCategory[] = Array.from(catMap.values())
    .map((cat) => ({
      categoryId: cat.categoryId,
      categoryName: cat.categoryName,
      value: cat.value,
      percentOfTotal: pct(cat.value, totalLiabilities),
      children: cat.children
        .map((c) => ({
          accountTypeId: c.id,
          accountTypeName: c.name,
          value: c.value,
          percentOfParent: pct(c.value, cat.value),
          percentOfTotal: pct(c.value, totalLiabilities),
          ...(c.promoValue !== null && {
            hasActivePromo: true as const,
            promoValue: c.promoValue,
          }),
        }))
        .sort((a, b) => a.value - b.value),
    }))
    .sort((a, b) => a.value - b.value);

  return {
    totalLiabilities,
    currentLiabilities,
    nonCurrentLiabilities,
    asOf: asOf ?? "",
    byCategory,
  };
}

/**
 * Hierarchical period-over-period change (category → type → account) for
 * liability categories only. `change > 0` means the (negative) balance moved
 * toward zero — i.e. debt was paid down. `% Change` is computed against
 * `|startValue|` so its sign matches `change`: a paydown reads as `+X%`
 * (good, green) and a balance increase reads as `-X%` (bad, red). `% Change`
 * is `null` when the start balance is zero (new debt opened mid-period).
 */
export async function getLiabilityPerformance(
  dateFrom: string,
  dateTo?: string
): Promise<LiabilityPerformanceData> {
  // Both, or a range that starts after today would show every debt as new.
  const startDate = cappedAtToday(dateFrom);
  const endDate = cappedAtToday(dateTo);

  // The badge names the earliest-ending active transfer that still has a
  // balance (Issue #427), from the same request-cached split the tracker and
  // the debt-mix tiles read.
  const [result, { transfers }] = await Promise.all([
    db.execute(sql`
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
    WHERE b.is_liability
      AND b.balance_date IN (${startDate}, ${endDate})
    GROUP BY
      b.account_type_category_id, b.account_type_category,
      b.account_type_id, b.account_type,
      b.account_id, b.account_name
    ORDER BY b.account_type_category_id, b.account_type_id, b.account_id
  `),
    getActiveTransferBalances(dateTo),
  ]);

  type Row = {
    category_id: number;
    category_name: string;
    account_type_id: number;
    account_type_name: string;
    account_id: number;
    account_name: string;
    start_balance: string;
    end_balance: string;
  };

  const rows = result.rows as Row[];
  const badges = promoBadgeByAccount(transfers);

  const catMap = new Map<
    number,
    {
      categoryId: number;
      categoryName: string;
      currentValue: number;
      startValue: number;
      types: Map<
        number,
        {
          accountTypeId: number;
          accountTypeName: string;
          currentValue: number;
          startValue: number;
          accounts: {
            accountId: number;
            accountName: string;
            currentValue: number;
            startValue: number;
            activePromo?: { apr: number; endDate: string };
          }[];
        }
      >;
    }
  >();

  for (const row of rows) {
    const startValue = parseFloat(row.start_balance) || 0;
    const currentValue = parseFloat(row.end_balance) || 0;

    let cat = catMap.get(row.category_id);
    if (!cat) {
      cat = {
        categoryId: row.category_id,
        categoryName: row.category_name,
        currentValue: 0,
        startValue: 0,
        types: new Map(),
      };
      catMap.set(row.category_id, cat);
    }
    cat.currentValue += currentValue;
    cat.startValue += startValue;

    let type = cat.types.get(row.account_type_id);
    if (!type) {
      type = {
        accountTypeId: row.account_type_id,
        accountTypeName: row.account_type_name,
        currentValue: 0,
        startValue: 0,
        accounts: [],
      };
      cat.types.set(row.account_type_id, type);
    }
    type.currentValue += currentValue;
    type.startValue += startValue;
    const activePromo = badges.get(row.account_id);
    type.accounts.push({
      accountId: row.account_id,
      accountName: row.account_name,
      currentValue,
      startValue,
      ...(activePromo && { activePromo }),
    });
  }

  const totalCurrentValue = Array.from(catMap.values()).reduce(
    (s, c) => s + c.currentValue,
    0
  );
  const totalStartValue = Array.from(catMap.values()).reduce(
    (s, c) => s + c.startValue,
    0
  );
  const totalChange = totalCurrentValue - totalStartValue;

  const categories: PerformanceCategory[] = Array.from(catMap.values())
    .map((cat) => {
      const catChange = cat.currentValue - cat.startValue;

      const accountTypes: PerformanceAccountType[] = Array.from(
        cat.types.values()
      )
        .map((t) => {
          const typeChange = t.currentValue - t.startValue;

          const accounts = t.accounts
            .map((a) => {
              const change = a.currentValue - a.startValue;
              return {
                accountId: a.accountId,
                accountName: a.accountName,
                currentValue: a.currentValue,
                startValue: a.startValue,
                change,
                percentChange: percentChange(a.startValue, a.currentValue),
                percentOfParent: pct(a.currentValue, t.currentValue),
                percentOfTotal: pct(a.currentValue, totalCurrentValue),
                ...(a.activePromo && { activePromo: a.activePromo }),
              };
            })
            // Largest debt by magnitude first.
            .sort((x, y) => x.currentValue - y.currentValue);

          return {
            accountTypeId: t.accountTypeId,
            accountTypeName: t.accountTypeName,
            currentValue: t.currentValue,
            startValue: t.startValue,
            change: typeChange,
            percentChange: percentChange(t.startValue, t.currentValue),
            percentOfParent: pct(t.currentValue, cat.currentValue),
            percentOfTotal: pct(t.currentValue, totalCurrentValue),
            accounts,
          };
        })
        .sort((x, y) => x.currentValue - y.currentValue);

      return {
        categoryId: cat.categoryId,
        categoryName: cat.categoryName,
        currentValue: cat.currentValue,
        startValue: cat.startValue,
        change: catChange,
        percentChange: percentChange(cat.startValue, cat.currentValue),
        percentOfTotal: pct(cat.currentValue, totalCurrentValue),
        accountTypes,
      };
    })
    .sort((x, y) => x.currentValue - y.currentValue);

  return {
    totalCurrentValue,
    totalStartValue,
    totalChange,
    totalPercentChange: percentChange(totalStartValue, totalCurrentValue),
    categories,
  };
}

/**
 * Daily cumulative balance per liability account, for the stacked
 * time-series decomposition chart. Values are negative magnitudes.
 */
export async function getLiabilityTrendDecomposition(
  dateFrom?: string,
  dateTo?: string
): Promise<LiabilityDecompositionPoint[]> {
  const conditions = [sql`b.is_liability`];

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

/**
 * Aggregates payment and interest-accrual transactions on liability
 * accounts over the period. Returns a hierarchical structure (category →
 * account type → account) mirroring `getLiabilityPerformance`. Values
 * preserve their natural sign on the liability side: payments are positive
 * (paydown), interest is negative (added debt). `principalPaid =
 * totalPayments + interestAccrued` because the negative interest sum
 * subtracts the interest portion. Like the tab's balances, it stops at today,
 * so a transaction dated later doesn't count until its day.
 */
export async function getDebtServiceSummary(
  dateFrom: string,
  dateTo?: string
): Promise<DebtServiceData> {
  const endDate = cappedAtToday(dateTo);

  const result = await db.execute(sql`
    SELECT
      atc.account_type_category_id AS category_id,
      atc.account_type_category AS category_name,
      at.account_type_id,
      at.account_type AS account_type_name,
      a.account_id,
      a.account_name,
      COALESCE(SUM(CASE WHEN t.transaction_category_id IN (${PAYMENT_CATEGORIES})
        THEN t.amount ELSE 0 END), 0) AS payments,
      COALESCE(SUM(CASE WHEN t.transaction_category_id IN (${INTEREST_CATEGORIES})
        THEN t.amount ELSE 0 END), 0) AS interest
    FROM transactions t
    JOIN accounts a ON a.account_id = t.account_id
    JOIN account_types at ON at.account_type_id = a.account_type_id
    JOIN account_type_categories atc
      ON atc.account_type_category_id = at.account_type_category_id
    WHERE atc.account_type_category_id IN (${LIABILITY_IDS})
      AND t.transaction_date BETWEEN ${dateFrom}::date AND ${endDate}
      AND t.transaction_category_id IN (${DEBT_SERVICE_CATEGORIES})
    GROUP BY
      atc.account_type_category_id, atc.account_type_category,
      at.account_type_id, at.account_type,
      a.account_id, a.account_name
    ORDER BY atc.account_type_category_id, at.account_type_id, a.account_name
  `);

  type Row = {
    category_id: number;
    category_name: string;
    account_type_id: number;
    account_type_name: string;
    account_id: number;
    account_name: string;
    payments: string;
    interest: string;
  };

  const rows = result.rows as Row[];

  const catMap = new Map<
    number,
    {
      categoryId: number;
      categoryName: string;
      totalPayments: number;
      interestAccrued: number;
      types: Map<
        number,
        {
          accountTypeId: number;
          accountTypeName: string;
          totalPayments: number;
          interestAccrued: number;
          accounts: DebtServiceAccount[];
        }
      >;
    }
  >();

  for (const row of rows) {
    const totalPayments = parseFloat(row.payments) || 0;
    const interestAccrued = parseFloat(row.interest) || 0;
    const principalPaid = totalPayments + interestAccrued;

    let cat = catMap.get(row.category_id);
    if (!cat) {
      cat = {
        categoryId: row.category_id,
        categoryName: row.category_name,
        totalPayments: 0,
        interestAccrued: 0,
        types: new Map(),
      };
      catMap.set(row.category_id, cat);
    }
    cat.totalPayments += totalPayments;
    cat.interestAccrued += interestAccrued;

    let type = cat.types.get(row.account_type_id);
    if (!type) {
      type = {
        accountTypeId: row.account_type_id,
        accountTypeName: row.account_type_name,
        totalPayments: 0,
        interestAccrued: 0,
        accounts: [],
      };
      cat.types.set(row.account_type_id, type);
    }
    type.totalPayments += totalPayments;
    type.interestAccrued += interestAccrued;
    type.accounts.push({
      accountId: row.account_id,
      accountName: row.account_name,
      totalPayments,
      interestAccrued,
      principalPaid,
    });
  }

  const categories: DebtServiceCategory[] = Array.from(catMap.values()).map(
    (cat) => ({
      categoryId: cat.categoryId,
      categoryName: cat.categoryName,
      totalPayments: cat.totalPayments,
      interestAccrued: cat.interestAccrued,
      principalPaid: cat.totalPayments + cat.interestAccrued,
      accountTypes: Array.from(cat.types.values()).map((t) => ({
        accountTypeId: t.accountTypeId,
        accountTypeName: t.accountTypeName,
        totalPayments: t.totalPayments,
        interestAccrued: t.interestAccrued,
        principalPaid: t.totalPayments + t.interestAccrued,
        accounts: t.accounts,
      })),
    })
  );

  const totalPayments = categories.reduce((s, c) => s + c.totalPayments, 0);
  const interestAccrued = categories.reduce(
    (s, c) => s + c.interestAccrued,
    0
  );

  return {
    totalPayments,
    interestAccrued,
    principalPaid: totalPayments + interestAccrued,
    categories,
  };
}

/**
 * Bridges start balance to end balance via payments, interest, and a
 * residual "other" bar that closes the difference. All values preserve
 * their natural sign on the liability side, so `start + payments +
 * interest + other = end` reconciles directly.
 */
export async function getDebtWaterfall(
  dateFrom: string,
  dateTo?: string
): Promise<DebtWaterfallData> {
  const startDate = cappedAtToday(dateFrom);
  const endDate = cappedAtToday(dateTo);

  const balanceResult = await db.execute(sql`
    SELECT
      ${balanceOn(startDate, "start_balance")},
      ${balanceOn(endDate, "end_balance")}
    FROM v_account_balances_daily b
    WHERE b.is_liability
      AND b.balance_date IN (${startDate}, ${endDate})
  `);

  const balanceRow = (balanceResult.rows as {
    start_balance: string;
    end_balance: string;
  }[])[0];
  const startBalance = parseFloat(balanceRow?.start_balance) || 0;
  const endBalance = parseFloat(balanceRow?.end_balance) || 0;

  // From dateFrom, not startDate: in a range that starts after today, today's
  // payments would count against a balance that doesn't change.
  const txResult = await db.execute(sql`
    SELECT
      COALESCE(SUM(CASE WHEN t.transaction_category_id IN (${PAYMENT_CATEGORIES})
        THEN t.amount ELSE 0 END), 0) AS payments,
      COALESCE(SUM(CASE WHEN t.transaction_category_id IN (${INTEREST_CATEGORIES})
        THEN t.amount ELSE 0 END), 0) AS interest
    FROM transactions t
    JOIN accounts a ON a.account_id = t.account_id
    JOIN account_types at ON at.account_type_id = a.account_type_id
    WHERE at.account_type_category_id IN (${LIABILITY_IDS})
      AND t.transaction_date BETWEEN ${dateFrom}::date AND ${endDate}
  `);

  const txRow = (txResult.rows as { payments: string; interest: string }[])[0];
  const payments = parseFloat(txRow?.payments) || 0;
  const interestAccrued = parseFloat(txRow?.interest) || 0;

  const other = endBalance - startBalance - payments - interestAccrued;

  return {
    startBalance,
    endBalance,
    payments,
    interestAccrued,
    other,
  };
}
