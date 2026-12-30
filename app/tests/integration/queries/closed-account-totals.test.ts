import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { and, gt, inArray, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { accountBalanceHistory, accounts, transactions } from "@/drizzle/schema";
import { getCurrentNetWorth, getNetWorthTimeSeries } from "@/lib/queries/dashboard";
import {
  getNetWorthDrivers,
  getNetWorthTrendDecomposition,
  getNetWorthWaterfall,
} from "@/lib/queries/net-worth-drilldown";
import { rebuildAccountBalances } from "@/lib/queries/rebuild-balance";
import { deleteTestAccountsNamed } from "../account-cleanup";

/**
 * Summary's and Net Worth's totals agree on which accounts count (Issue #711).
 * Each case adds a checking account holding $70 and a card owing $60, and every
 * figure must move by the same amount. The rule itself is tested in
 * daily-balance-views.test.ts.
 */

const TYPE_CHECKING = 2; // Current Asset
const TYPE_CREDIT_CARD = 15; // Current Liability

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

const rebuild = (ids: number[]) => db.transaction((tx) => rebuildAccountBalances(tx, ids));

/** Both accounts, open, with a balance for each day through today. */
async function addAccounts(): Promise<number[]> {
  const added = await db
    .insert(accounts)
    .values([
      { accountName: `${PREFIX}: checking`, accountTypeId: TYPE_CHECKING },
      { accountName: `${PREFIX}: card`, accountTypeId: TYPE_CREDIT_CARD },
    ])
    .returning({ accountId: accounts.accountId });
  const ids = added.map((row) => row.accountId);
  const transactionDate = await daysAgo(FIRST_BALANCE);
  await db.insert(transactions).values(
    ["70.00", "-60.00"].map((amount, i) => ({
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
  const [trend, waterfall, drivers, decomposition] = await Promise.all([
    getNetWorthTimeSeries(dateFrom, dateTo),
    getNetWorthWaterfall(dateFrom, dateTo),
    getNetWorthDrivers(dateFrom, dateTo),
    getNetWorthTrendDecomposition(dateFrom, dateTo),
  ]);
  const point = trend.find((p) => p.date === lastDay)!;
  return {
    assets: { trend: point.totalAssets },
    liabilities: { trend: point.totalLiabilities },
    netWorth: {
      trend: point.netWorth,
      waterfall: waterfall.endNetWorth,
      // The accounts had no balance when the range starts, so all of theirs is change.
      drivers: drivers.totalChange,
      decomposition: decomposition
        .filter((p) => p.date === lastDay)
        .reduce((sum, p) => sum + p.cumulativeBalance, 0),
    },
  };
}

/** Every figure for today: with no end date, and in a range that ends today. */
async function todayFigures(): Promise<Figures> {
  const [current, noEnd, endsToday] = await Promise.all([
    getCurrentNetWorth(),
    rangeFigures(),
    daysAgo(0).then(rangeFigures),
  ]);
  const figures = (total: keyof typeof BOTH, summary: number) => ({
    summary,
    ...noEnd[total],
    ...Object.fromEntries(
      Object.entries(endsToday[total]).map(([name, value]) => [`${name}, ends today`, value])
    ),
  });
  return {
    assets: figures("assets", current.totalAssets),
    liabilities: figures("liabilities", current.totalLiabilities),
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

  it("open, no row for today: in every total", async () => {
    await expectMoved(todayFigures, BOTH, async () => {
      await dropLatestBalances(await addAccounts());
    });
  });
});

describe("a range that starts while an account is open and ends after it closes", CROSSES_MIDNIGHT, () => {
  it("counts it at the start and not at the end", async () => {
    const dateFrom = await daysAgo(20);
    const read = async () => {
      const [waterfall, drivers] = await Promise.all([
        getNetWorthWaterfall(dateFrom),
        getNetWorthDrivers(dateFrom),
      ]);
      return [waterfall.startNetWorth, waterfall.endNetWorth, drivers.totalChange];
    };

    const before = await read();
    await setDates(await addAccounts(), { closedDate: await daysAgo(10) });
    const after = await read();

    const [start, end, change] = after.map((n, i) => Math.round((n - before[i]) * 100) + 0);
    expect({ start, end, change }).toEqual({ start: 1000, end: 0, change: -1000 });
  });
});
