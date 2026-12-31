import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { and, gt, inArray, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { accountBalanceHistory, accounts, accountTerms, transactions } from "@/drizzle/schema";
import { getAccountBalances } from "@/lib/queries/accounts";
import {
  getAssetAllocation,
  getAssetPerformance,
  getAssetTrendDecomposition,
  getLiquidityBreakdown,
} from "@/lib/queries/assets-drilldown";
import { getActiveBalanceTransfers } from "@/lib/queries/balance-transfers";
import {
  getCurrentNetWorth,
  getNetWorthAsOf,
  getNetWorthTimeSeries,
} from "@/lib/queries/dashboard";
import { getCreditUtilization, getDebtCost, getDebtPositions } from "@/lib/queries/debt-cost";
import {
  getDebtServiceSummary,
  getDebtWaterfall,
  getLiabilityAllocation,
  getLiabilityPerformance,
  getLiabilityTrendDecomposition,
} from "@/lib/queries/liabilities-drilldown";
import {
  getNetWorthDrivers,
  getNetWorthTrendDecomposition,
  getNetWorthWaterfall,
} from "@/lib/queries/net-worth-drilldown";
import { rebuildAccountBalances } from "@/lib/queries/rebuild-balance";
import { deleteTestAccountsNamed } from "../account-cleanup";

/**
 * The totals on Summary, Net Worth, Assets, Liabilities and Dashboard → Accounts
 * agree on which accounts count (Issue #711). Most cases add a checking account holding
 * $70 and a card owing $60, and every figure must move by the same amount. One
 * adds a restricted asset instead, and the last ones check which days Summary's
 * headline and the other tabs' figures are for. The rule itself is tested in
 * daily-balance-views.test.ts.
 */

const TYPE_CHECKING = 2; // Current Asset
const TYPE_CREDIT_CARD = 15; // Current Liability
const TYPE_ESCROW = 6; // Restricted Asset
/** A transaction_categories row vitest-setup.ts guarantees, with a debt payment role. */
const DEBT_PAYMENT = 13;

const PREFIX = "Closed Account Totals";

/** A run that crosses midnight UTC can see two days. */
const CROSSES_MIDNIGHT = { retry: 1 };

/** How far each total moves, in cents, when both accounts count and when neither does. */
const BOTH = { assets: 7000, liabilities: -6000, netWorth: 1000 };
const NEITHER = { assets: 0, liabilities: 0, netWorth: 0 };

/** Days ago: the accounts' only transactions, and a range start before them. */
const FIRST_BALANCE = 40;
const RANGE_START = 60;

const clear = () => deleteTestAccountsNamed(PREFIX);
beforeEach(clear);
afterEach(clear);

/** Postgres's CURRENT_DATE minus `days`, as YYYY-MM-DD. */
async function daysAgo(days: number): Promise<string> {
  const result = await db.execute<{ d: string }>(
    sql`SELECT (CURRENT_DATE - ${days}::integer)::text AS d`
  );
  return result.rows[0].d;
}

/** An account of each type, open, with one transaction and a balance for each day since. */
async function addAccountsOf(
  rows: { name: string; accountTypeId: number; amount: string }[],
  transactionDate: string
): Promise<number[]> {
  const added = await db
    .insert(accounts)
    .values(rows.map((row) => ({ accountName: `${PREFIX}: ${row.name}`, accountTypeId: row.accountTypeId })))
    .returning({ accountId: accounts.accountId });
  const ids = added.map((row) => row.accountId);
  await db.insert(transactions).values(
    rows.map(({ amount }, i) => ({
      transactionDescription: PREFIX,
      transactionDate,
      accountId: ids[i],
      amount,
      transactionTypeId: 1,
      transactionCategoryId: 1,
    }))
  );
  await rebuild(ids);
  return ids;
}

const rebuild = (ids: number[]) => db.transaction((tx) => rebuildAccountBalances(tx, ids));

/** Both accounts, open, with a balance for each day through today. */
const addAccounts = async (transactionDate?: string) =>
  addAccountsOf(
    [
      { name: "checking", accountTypeId: TYPE_CHECKING, amount: "70.00" },
      { name: "card", accountTypeId: TYPE_CREDIT_CARD, amount: "-60.00" },
    ],
    transactionDate ?? (await daysAgo(FIRST_BALANCE))
  );

/** Saves the accounts' dates without rebuilding their balances, as the app does. */
async function setDates(
  ids: number[],
  dates: { openedDate?: string; closedDate?: string }
): Promise<void> {
  await db.update(accounts).set(dates).where(inArray(accounts.accountId, ids));
}

/** Leaves each account's last stored balance two days ago. */
async function dropLatestBalances(ids: number[]): Promise<void> {
  await db
    .delete(accountBalanceHistory)
    .where(
      and(
        inArray(accountBalanceHistory.accountId, ids),
        gt(accountBalanceHistory.balanceDate, await daysAgo(2))
      )
    );
}

/** What each figure says a total is, by figure. */
type Figures = Record<keyof typeof BOTH, Record<string, number>>;

/** Every figure for the last day of a range that ends on `dateTo`, or today without one. */
async function rangeFigures(dateTo?: string): Promise<Figures> {
  const dateFrom = await daysAgo(RANGE_START);
  const lastDay = dateTo ?? (await daysAgo(0));
  const [summary, trend, waterfall, drivers, decomposition] = await Promise.all([
    getNetWorthAsOf(dateTo),
    getNetWorthTimeSeries(dateFrom, dateTo),
    getNetWorthWaterfall(dateFrom, dateTo),
    getNetWorthDrivers(dateFrom, dateTo),
    getNetWorthTrendDecomposition(dateFrom, dateTo),
  ]);
  const [allocation, performance, liquidity, assetTrend] = await Promise.all([
    getAssetAllocation(dateTo),
    getAssetPerformance(dateFrom, dateTo),
    getLiquidityBreakdown(dateTo),
    getAssetTrendDecomposition(dateFrom, dateTo),
  ]);
  const [debts, debtPerformance, debtTrend, debtWaterfall, positions] = await Promise.all([
    getLiabilityAllocation(dateTo),
    getLiabilityPerformance(dateFrom, dateTo),
    getLiabilityTrendDecomposition(dateFrom, dateTo),
    getDebtWaterfall(dateFrom, dateTo),
    getDebtPositions(dateTo),
  ]);
  const point = trend.find((p) => p.date === lastDay)!;
  const onLastDay = (points: { date: string; cumulativeBalance: number }[]) =>
    points
      .filter((p) => p.date === lastDay)
      .reduce((sum, p) => sum + p.cumulativeBalance, 0);
  return {
    assets: {
      summary: summary.totalAssets,
      trend: point.totalAssets,
      allocation: allocation.totalAssets,
      performance: performance.totalCurrentValue,
      liquidity: liquidity.total,
      "Assets' trend": onLastDay(assetTrend),
    },
    liabilities: {
      summary: summary.totalLiabilities,
      trend: point.totalLiabilities,
      allocation: debts.totalLiabilities,
      performance: debtPerformance.totalCurrentValue,
      "Liabilities' trend": onLastDay(debtTrend),
      waterfall: debtWaterfall.endBalance,
      "debt positions": positions.reduce((sum, p) => sum + p.balance, 0),
    },
    netWorth: {
      summary: summary.netWorth,
      trend: point.netWorth,
      waterfall: waterfall.endNetWorth,
      // The accounts had no balance when the range starts, so all of theirs is change.
      drivers: drivers.totalChange,
      decomposition: onLastDay(decomposition),
    },
  };
}

/** Every figure for today: with no end date, and in a range that ends today. */
async function todayFigures(): Promise<Figures> {
  const [current, noEnd, endsToday, accountRows] = await Promise.all([
    getCurrentNetWorth(),
    rangeFigures(),
    daysAgo(0).then(rangeFigures),
    getAccountBalances(),
  ]);
  /** A section's total row on Dashboard → Accounts. */
  const sectionTotal = (section: "isAsset" | "isLiability") =>
    accountRows.find((row) => row[section] && row.accountTypeCategory === null)!.balance;
  const figures = (total: keyof typeof BOTH, headline: number) => ({
    "Net Worth's headline": headline,
    ...noEnd[total],
    ...Object.fromEntries(
      Object.entries(endsToday[total]).map(([name, value]) => [`${name}, ends today`, value])
    ),
  });
  return {
    assets: {
      ...figures("assets", current.totalAssets),
      "Dashboard → Accounts": sectionTotal("isAsset"),
    },
    liabilities: {
      ...figures("liabilities", current.totalLiabilities),
      "Dashboard → Accounts": sectionTotal("isLiability"),
    },
    netWorth: figures("netWorth", current.netWorth),
  };
}

/** Runs `change`, and expects every figure `read` gives to move by `expected`. */
async function expectMoved(
  read: () => Promise<Figures>,
  expected: typeof BOTH,
  change: () => Promise<unknown>
): Promise<void> {
  const before = await read();
  await change();
  const after = await read();

  const totals = Object.keys(BOTH) as (keyof typeof BOTH)[];
  const each = (cents: (total: keyof typeof BOTH, figure: string) => number) =>
    Object.fromEntries(
      totals.map((total) => [
        total,
        Object.fromEntries(Object.keys(before[total]).map((name) => [name, cents(total, name)])),
      ])
    );
  expect(
    each((total, name) => Math.round((after[total][name] - before[total][name]) * 100) + 0)
  ).toEqual(each((total) => expected[total]));
}

describe("every total counts the same accounts", CROSSES_MIDNIGHT, () => {
  it("closed, balances not rebuilt: in no total", async () => {
    await expectMoved(todayFigures, NEITHER, async () => {
      await setDates(await addAccounts(), { closedDate: await daysAgo(10) });
    });
  });

  it("closed, balances rebuilt: in no total", async () => {
    await expectMoved(todayFigures, NEITHER, async () => {
      const ids = await addAccounts();
      await setDates(ids, { closedDate: await daysAgo(10) });
      await rebuild(ids);
    });
  });

  it("closed today: in no total for today", async () => {
    await expectMoved(todayFigures, NEITHER, async () => {
      await setDates(await addAccounts(), { closedDate: await daysAgo(0) });
    });
  });

  it("closed, for a day it was open: in every total", async () => {
    const dayBefore = await daysAgo(11);
    await expectMoved(() => rangeFigures(dayBefore), BOTH, async () => {
      await setDates(await addAccounts(), { closedDate: await daysAgo(10) });
    });
  });

  it("closing in 30 days, no row for today: in every total", async () => {
    await expectMoved(todayFigures, BOTH, async () => {
      const ids = await addAccounts();
      await setDates(ids, { closedDate: await daysAgo(-30) });
      await dropLatestBalances(ids);
    });
  });

  it("opened later than its first balances: in no total before that date", async () => {
    const dayBefore = await daysAgo(11);
    await expectMoved(() => rangeFigures(dayBefore), NEITHER, async () => {
      await setDates(await addAccounts(), { openedDate: await daysAgo(10) });
    });
  });

  it("opens tomorrow: in no total for today", async () => {
    await expectMoved(todayFigures, NEITHER, async () => {
      await setDates(await addAccounts(), { openedDate: await daysAgo(-1) });
    });
  });

  it("open, no row for today: in every total", async () => {
    await expectMoved(todayFigures, BOTH, async () => {
      await dropLatestBalances(await addAccounts());
    });
  });

  // The seed has no Restricted Asset account, so nothing else here would notice
  // a net worth figure that counted one.
  it("a restricted asset: in total assets, and in no net worth figure", async () => {
    await expectMoved(todayFigures, { assets: 5000, liabilities: 0, netWorth: 0 }, async () => {
      await addAccountsOf(
        [{ name: "escrow", accountTypeId: TYPE_ESCROW, amount: "50.00" }],
        await daysAgo(FIRST_BALANCE)
      );
    });
  });
});

describe("a range that starts while an account is open and ends after it closes", CROSSES_MIDNIGHT, () => {
  it("counts it at the start and not at the end", async () => {
    const dateFrom = await daysAgo(20);
    const read = async () => {
      const [waterfall, drivers, assets, debts, debtWaterfall] = await Promise.all([
        getNetWorthWaterfall(dateFrom),
        getNetWorthDrivers(dateFrom),
        getAssetPerformance(dateFrom),
        getLiabilityPerformance(dateFrom),
        getDebtWaterfall(dateFrom),
      ]);
      return {
        start: waterfall.startNetWorth,
        end: waterfall.endNetWorth,
        change: drivers.totalChange,
        assetsStart: assets.totalStartValue,
        assetsEnd: assets.totalCurrentValue,
        assetsChange: assets.totalChange,
        debtsStart: debts.totalStartValue,
        debtsEnd: debts.totalCurrentValue,
        debtsChange: debts.totalChange,
        debtWaterfallStart: debtWaterfall.startBalance,
        debtWaterfallEnd: debtWaterfall.endBalance,
      };
    };

    const before = await read();
    await setDates(await addAccounts(), { closedDate: await daysAgo(10) });
    const after = await read();

    const moved = Object.fromEntries(
      (Object.keys(before) as (keyof typeof before)[]).map((name) => [
        name,
        Math.round((after[name] - before[name]) * 100) + 0,
      ])
    );
    expect(moved).toEqual({
      start: 1000,
      end: 0,
      change: -1000,
      assetsStart: 7000,
      assetsEnd: 0,
      assetsChange: -7000,
      debtsStart: -6000,
      debtsEnd: 0,
      debtsChange: 6000,
      debtWaterfallStart: -6000,
      debtWaterfallEnd: 0,
    });
  });
});

describe("Summary's headline", CROSSES_MIDNIGHT, () => {
  it("is zero, as of the range's last day, when no account counts then", async () => {
    // Long before any other account has a balance.
    const [opened, lastOpenDay, closed, end] = ["1990-01-01", "1990-01-09", "1990-01-10", "1990-01-20"];
    await setDates(await addAccounts(opened), { closedDate: closed });

    const [atEnd, whileOpen, trend, waterfall] = await Promise.all([
      getNetWorthAsOf(end),
      getNetWorthAsOf(lastOpenDay),
      getNetWorthTimeSeries(opened, end),
      getNetWorthWaterfall(opened, end),
    ]);

    // The trend stops with the accounts, so its last point isn't the range's last day.
    const open = { date: lastOpenDay, totalAssets: 70, totalLiabilities: -60, netWorth: 10 };
    expect(trend.at(-1)).toEqual(open);
    expect(whileOpen).toEqual(open);
    expect(atEnd).toEqual({ date: end, totalAssets: 0, totalLiabilities: 0, netWorth: 0 });
    expect(waterfall.endNetWorth).toBe(0);
  });

  it("is today's with no end date, and with one after today", async () => {
    const [today, tomorrow, yesterday] = await Promise.all([0, -1, 1].map(daysAgo));
    // Something changes today, so yesterday's figures differ.
    await addAccounts(today);

    const [noEnd, endsTomorrow, endsYesterday, current] = await Promise.all([
      getNetWorthAsOf(),
      getNetWorthAsOf(tomorrow),
      getNetWorthAsOf(yesterday),
      getCurrentNetWorth(),
    ]);

    expect(noEnd).toEqual({ date: today, ...current });
    expect(endsTomorrow).toEqual(noEnd);
    expect(endsYesterday.date).toBe(yesterday);
    expect(endsYesterday.netWorth).not.toBe(noEnd.netWorth);
  });
});

describe("Net Worth's changes, for a range past today", CROSSES_MIDNIGHT, () => {
  const changes = async (dateFrom: string, dateTo?: string) => {
    const [waterfall, drivers] = await Promise.all([
      getNetWorthWaterfall(dateFrom, dateTo),
      getNetWorthDrivers(dateFrom, dateTo),
    ]);
    return { waterfall, drivers };
  };

  it("are through today when it ends after today", async () => {
    const [today, tomorrow, start] = await Promise.all([0, -1, RANGE_START].map(daysAgo));
    // The range starts before these accounts, so there's a change to show.
    await addAccounts();

    const endsToday = await changes(start, today);
    expect(endsToday.waterfall.endNetWorth).toBeCloseTo((await getCurrentNetWorth()).netWorth, 2);
    expect(endsToday.waterfall.endNetWorth).not.toBeCloseTo(0, 2);
    expect(await changes(start, tomorrow)).toEqual(endsToday);
  });

  it("are none when it starts after today", async () => {
    const [tomorrow, dayAfter] = await Promise.all([-1, -2].map(daysAgo));
    await addAccounts();
    const { netWorth } = await getCurrentNetWorth();

    for (const dateTo of [undefined, dayAfter]) {
      const { waterfall, drivers } = await changes(tomorrow, dateTo);
      expect(waterfall.startNetWorth).toBeCloseTo(netWorth, 2);
      expect(waterfall.endNetWorth).toBeCloseTo(netWorth, 2);
      expect(drivers.totalChange).toBeCloseTo(0, 2);
    }
  });
});

describe("Assets, for a range past today", CROSSES_MIDNIGHT, () => {
  const figures = async (dateFrom: string, dateTo?: string) => {
    const [allocation, performance, liquidity] = await Promise.all([
      getAssetAllocation(dateTo),
      getAssetPerformance(dateFrom, dateTo),
      getLiquidityBreakdown(dateTo),
    ]);
    return { allocation, performance, liquidity };
  };

  it("is through today when it ends after today", async () => {
    const [today, tomorrow, start] = await Promise.all([0, -1, RANGE_START].map(daysAgo));
    await addAccounts();
    const { totalAssets } = await getCurrentNetWorth();

    const endsToday = await figures(start, today);
    expect(endsToday.allocation.totalAssets).toBeCloseTo(totalAssets, 2);
    expect(endsToday.allocation.totalAssets).not.toBeCloseTo(0, 2);
    expect(await figures(start, tomorrow)).toEqual(endsToday);
  });

  it("shows no change when it starts after today", async () => {
    const [tomorrow, dayAfter] = await Promise.all([-1, -2].map(daysAgo));
    await addAccounts();
    const { totalAssets } = await getCurrentNetWorth();

    for (const dateTo of [undefined, dayAfter]) {
      const { performance } = await figures(tomorrow, dateTo);
      expect(performance.totalStartValue).toBeCloseTo(totalAssets, 2);
      expect(performance.totalCurrentValue).toBeCloseTo(totalAssets, 2);
    }
  });
});

describe("Liabilities, for a range past today", CROSSES_MIDNIGHT, () => {
  const figures = async (dateFrom: string, dateTo?: string) => {
    const [allocation, performance, waterfall, debtService, transfers, cost, utilization] =
      await Promise.all([
        getLiabilityAllocation(dateTo),
        getLiabilityPerformance(dateFrom, dateTo),
        getDebtWaterfall(dateFrom, dateTo),
        getDebtServiceSummary(dateFrom, dateTo),
        getActiveBalanceTransfers(dateFrom, dateTo),
        getDebtCost(dateFrom, dateTo),
        getCreditUtilization(dateTo),
      ]);
    return { allocation, performance, waterfall, debtService, transfers, cost, utilization };
  };

  /** The usual accounts, and a payment on the card dated `date`. The card's terms go with it. */
  const addAccountsWithPayment = async (date: string) => {
    const [, card] = await addAccounts();
    await db
      .insert(accountTerms)
      .values({ accountId: card, effectiveOn: await daysAgo(FIRST_BALANCE), apr: "20", creditLimit: "500.00" });
    await db.insert(transactions).values({
      transactionDescription: PREFIX,
      transactionDate: date,
      accountId: card,
      amount: "25.00",
      transactionTypeId: 1,
      transactionCategoryId: DEBT_PAYMENT,
    });
    await rebuild([card]);
  };

  it("is through today when it ends after today", async () => {
    const [today, tomorrow, start] = await Promise.all([0, -1, RANGE_START].map(daysAgo));
    await addAccountsWithPayment(tomorrow);
    const { totalLiabilities } = await getCurrentNetWorth();

    const endsToday = await figures(start, today);
    expect(endsToday.allocation.totalLiabilities).toBeCloseTo(totalLiabilities, 2);
    expect(endsToday.allocation.totalLiabilities).not.toBeCloseTo(0, 2);
    // The card's terms give these. balance-transfers.test.ts has its own case for the transfers.
    expect(endsToday.cost).not.toBeNull();
    expect(endsToday.utilization).not.toBeNull();
    expect(await figures(start, tomorrow)).toEqual(endsToday);
  });

  it("shows no change and no payments when it starts after today", async () => {
    const [today, tomorrow, dayAfter] = await Promise.all([0, -1, -2].map(daysAgo));
    // One today, which a range from tomorrow must not count, and one tomorrow.
    await addAccountsWithPayment(today);
    await addAccountsWithPayment(tomorrow);
    const { totalLiabilities } = await getCurrentNetWorth();

    for (const dateTo of [undefined, dayAfter]) {
      const { performance, waterfall, debtService } = await figures(tomorrow, dateTo);
      expect(performance.totalStartValue).toBeCloseTo(totalLiabilities, 2);
      expect(performance.totalCurrentValue).toBeCloseTo(totalLiabilities, 2);
      expect(waterfall.startBalance).toBeCloseTo(totalLiabilities, 2);
      expect(waterfall).toMatchObject({ payments: 0, interestAccrued: 0 });
      expect(waterfall.other).toBeCloseTo(0, 2);
      expect(debtService.totalPayments).toBe(0);
    }
  });
});
