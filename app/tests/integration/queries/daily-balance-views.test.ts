import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { like, sql, TransactionRollbackError } from "drizzle-orm";
import { db } from "@/lib/db";
import {
  accountBalanceHistory,
  accounts,
  accountTypeCategories,
  accountTypes,
} from "@/drizzle/schema";
import { RESTRICTED_ASSET_CATEGORY, SHIPPED_ROWS } from "@/lib/constants/reference-ids";
import { isLiabilityCategory } from "@/lib/queries/liability-categories";
import { deleteTestAccountsNamed } from "../account-cleanup";

/**
 * v_account_balances_daily and v_net_worth_daily (migration 0016, Issue #711,
 * ADR 0012): which accounts count on which day, and what they add up to.
 *
 * Balances are written straight into account_balance_history, not rebuilt, so
 * each case can store the rows a rebuild would have removed. Dates come from
 * Postgres's CURRENT_DATE, which the views carry balances forward to.
 */

const TYPE_CHECKING = 2; // Current Asset, liquid
const TYPE_ESCROW = 6; // Restricted Asset
const TYPE_CREDIT_CARD = 15; // Current Liability

const PREFIX = "Daily Balance Views";

/** A run that crosses midnight UTC can see two days. */
const CROSSES_MIDNIGHT = { retry: 1 };

/** This suite's rows, a killed run's included. */
async function clear() {
  await deleteTestAccountsNamed(PREFIX);
  await db.delete(accountTypes).where(like(accountTypes.accountType, `${PREFIX}%`));
  await db
    .delete(accountTypeCategories)
    .where(like(accountTypeCategories.accountTypeCategory, `${PREFIX}%`));
}

beforeEach(clear);
afterEach(clear);

/** Postgres's CURRENT_DATE minus `days`, as YYYY-MM-DD. */
async function daysAgo(days: number): Promise<string> {
  const result = await db.execute<{ d: string }>(
    sql`SELECT (CURRENT_DATE - ${days}::integer)::text AS d`
  );
  return result.rows[0].d;
}

/** An account with its stored balances, `[date, balance]`. */
async function createAccount(
  name: string,
  balances: [string, string][],
  fields: Partial<typeof accounts.$inferInsert> = {}
): Promise<number> {
  const [{ accountId }] = await db
    .insert(accounts)
    .values({ accountName: `${PREFIX}: ${name}`, accountTypeId: TYPE_CHECKING, ...fields })
    .returning({ accountId: accounts.accountId });
  for (const [balanceDate, cumulativeBalance] of balances) {
    await db
      .insert(accountBalanceHistory)
      .values({ accountId, balanceDate, dailyBalance: "0.00", cumulativeBalance });
  }
  return accountId;
}

/** The days the account counts, with its balance on each. */
async function daysCounted(accountId: number): Promise<[string, string][]> {
  const { rows } = await db.execute<{ d: string; balance: string }>(sql`
    SELECT balance_date::text AS d, balance FROM v_account_balances_daily
    WHERE account_id = ${accountId} ORDER BY balance_date
  `);
  return rows.map((row) => [row.d, row.balance]);
}

async function flagsOf(accountId: number) {
  const { rows } = await db.execute(sql`
    SELECT DISTINCT is_asset, is_liability, in_net_worth FROM v_account_balances_daily
    WHERE account_id = ${accountId}
  `);
  return rows;
}

/** v_net_worth_daily on `date`, as text, or undefined when the day has no row. */
async function totalsOn(date: string) {
  const { rows } = await db.execute<{ assets: string; liabilities: string; net_worth: string }>(sql`
    SELECT total_assets AS assets, total_liabilities AS liabilities, net_worth
    FROM v_net_worth_daily WHERE balance_date = ${date}::date
  `);
  return rows[0];
}

/** How far each of today's totals moves when `add` runs, in cents. */
async function movedToday(add: () => Promise<unknown>) {
  const today = await daysAgo(0);
  const before = await totalsOn(today);
  await add();
  const after = await totalsOn(today);
  const cents = (key: keyof typeof after) =>
    Math.round(Number(after[key]) * 100) - Math.round(Number(before[key]) * 100);
  return {
    assets: cents("assets"),
    liabilities: cents("liabilities"),
    netWorth: cents("net_worth"),
  };
}

describe("v_account_balances_daily: the days an account counts", CROSSES_MIDNIGHT, () => {
  it("leaves out rows stored on the closed date and after it", async () => {
    const [d3, d2, d1, today] = await Promise.all([3, 2, 1, 0].map(daysAgo));
    const id = await createAccount(
      "stored past closing",
      [[d3, "70.00"], [d2, "70.00"], [d1, "70.00"], [today, "70.00"]],
      { closedDate: d2 }
    );

    expect(await daysCounted(id)).toEqual([[d3, "70.00"]]);
  });

  it("carries the last balance forward to the day before the closed date", async () => {
    const [d5, d4, d3, d2] = await Promise.all([5, 4, 3, 2].map(daysAgo));
    const id = await createAccount("gap before closing", [[d5, "70.00"]], { closedDate: d2 });

    expect(await daysCounted(id)).toEqual([[d5, "70.00"], [d4, "70.00"], [d3, "70.00"]]);
  });

  it("doesn't count an account on the day it closes", async () => {
    const [d2, d1, today] = await Promise.all([2, 1, 0].map(daysAgo));
    const id = await createAccount("closes today", [[d2, "70.00"]], { closedDate: today });

    expect(await daysCounted(id)).toEqual([[d2, "70.00"], [d1, "70.00"]]);
  });

  it.each([
    ["tomorrow", -1],
    ["in 30 days", -30],
  ])("counts an account that closes %s through today, and no further", async (name, days) => {
    const [d2, d1, today] = await Promise.all([2, 1, 0].map(daysAgo));
    const id = await createAccount(`closes ${name}`, [[d2, "70.00"]], {
      closedDate: await daysAgo(days),
    });

    expect(await daysCounted(id)).toEqual([[d2, "70.00"], [d1, "70.00"], [today, "70.00"]]);
  });

  it("leaves out rows stored before the opened date, and counts that date", async () => {
    const [d3, d2, d1, today] = await Promise.all([3, 2, 1, 0].map(daysAgo));
    const id = await createAccount(
      "opened later",
      [[d3, "10.00"], [d2, "20.00"], [d1, "30.00"], [today, "40.00"]],
      { openedDate: d2 }
    );

    expect(await daysCounted(id)).toEqual([[d2, "20.00"], [d1, "30.00"], [today, "40.00"]]);
  });

  it("carries an open account's latest balance forward to today, once a day", async () => {
    const [d4, d3, d2, d1, today] = await Promise.all([4, 3, 2, 1, 0].map(daysAgo));
    const id = await createAccount("open", [[d4, "100.00"], [d3, "70.00"]]);

    expect(await daysCounted(id)).toEqual([
      [d4, "100.00"],
      [d3, "70.00"],
      [d2, "70.00"],
      [d1, "70.00"],
      [today, "70.00"],
    ]);
  });

  it("has no rows for an open account with no stored balance", async () => {
    // Never committed, so ensureTodayBalances() in another process can't give it one.
    let days: unknown;
    await db
      .transaction(async (tx) => {
        const [{ accountId }] = await tx
          .insert(accounts)
          .values({ accountName: `${PREFIX}: no balances`, accountTypeId: TYPE_CHECKING })
          .returning({ accountId: accounts.accountId });
        const { rows } = await tx.execute(
          sql`SELECT balance_date FROM v_account_balances_daily WHERE account_id = ${accountId}`
        );
        days = rows;
        tx.rollback();
      })
      .catch((error) => {
        if (!(error instanceof TransactionRollbackError)) throw error;
      });

    expect(days).toEqual([]);
  });
});

describe("v_account_balances_daily: what an account counts toward", () => {
  const shipped = SHIPPED_ROWS.find((group) => group.table === "account_type_categories")!.expected;

  // The view's SQL holds these ids as numbers, so this is what ties them to
  // reference-ids.ts.
  it.each(shipped)("flags $name as reference-ids.ts does", async ({ id: categoryId, name }) => {
    const [{ accountTypeId }] = await db
      .insert(accountTypes)
      .values({ accountType: `${PREFIX}: ${name}`, accountTypeCategoryId: categoryId })
      .returning({ accountTypeId: accountTypes.accountTypeId });
    const id = await createAccount(name, [[await daysAgo(0), "1.00"]], { accountTypeId });

    expect(await flagsOf(id)).toEqual([
      {
        is_asset: !isLiabilityCategory(categoryId),
        is_liability: isLiabilityCategory(categoryId),
        in_net_worth: categoryId !== RESTRICTED_ASSET_CATEGORY.id,
      },
    ]);
  });

  it("counts a category the user added in net worth, and in neither total", async () => {
    const [{ categoryId }] = await db
      .insert(accountTypeCategories)
      .values({ accountTypeCategory: `${PREFIX}: added` })
      .returning({ categoryId: accountTypeCategories.accountTypeCategoryId });
    const [{ accountTypeId }] = await db
      .insert(accountTypes)
      .values({ accountType: `${PREFIX}: added`, accountTypeCategoryId: categoryId })
      .returning({ accountTypeId: accountTypes.accountTypeId });
    const today = await daysAgo(0);
    let id = 0;

    const moved = await movedToday(async () => {
      id = await createAccount("added category", [[today, "70.00"]], { accountTypeId });
    });

    expect(await flagsOf(id)).toEqual([
      { is_asset: false, is_liability: false, in_net_worth: true },
    ]);
    expect(moved).toEqual({ assets: 0, liabilities: 0, netWorth: 7000 });
  });

  it.each([
    ["the account's own", "illiquid", "illiquid"],
    ["its type's, when the account has none", null, "liquid"],
  ])("gives the liquidity class: %s", async (name, liquidityClass, expected) => {
    const today = await daysAgo(0);
    const id = await createAccount(name, [[today, "70.00"]], { liquidityClass });

    const { rows } = await db.execute(sql`
      SELECT account_name, account_type_id, account_type, account_type_category_id,
             account_type_category, liquidity_class
      FROM v_account_balances_daily
      WHERE account_id = ${id} AND balance_date = ${today}::date
    `);
    expect(rows).toEqual([
      {
        account_name: `${PREFIX}: ${name}`,
        account_type_id: TYPE_CHECKING,
        account_type: "Checking Account",
        account_type_category_id: 1,
        account_type_category: "Current Asset",
        liquidity_class: expected,
      },
    ]);
  });
});

describe("v_net_worth_daily", CROSSES_MIDNIGHT, () => {
  it("counts every open account today when only one has a row for today", async () => {
    const [d3, today] = await Promise.all([3, 0].map(daysAgo));

    const moved = await movedToday(async () => {
      await createAccount("checking", [[today, "70.00"]]);
      await createAccount("escrow", [[d3, "25.00"]], { accountTypeId: TYPE_ESCROW });
      await createAccount("card", [[d3, "-60.00"]], { accountTypeId: TYPE_CREDIT_CARD });
    });

    expect(moved).toEqual({ assets: 9500, liabilities: -6000, netWorth: 1000 });
  });

  // In 1990, before any other row in the database.
  it.each([
    ["an asset", TYPE_CHECKING, { assets: "70.00", liabilities: "0", net_worth: "70.00" }],
    ["a restricted asset", TYPE_ESCROW, { assets: "70.00", liabilities: "0", net_worth: "0" }],
    ["a liability", TYPE_CREDIT_CARD, { assets: "0", liabilities: "70.00", net_worth: "70.00" }],
  ])("gives 0, not NULL, for the totals %s isn't in", async (name, accountTypeId, expected) => {
    await createAccount(name, [["1990-01-01", "70.00"]], { accountTypeId, closedDate: "1990-01-02" });

    expect(await totalsOn("1990-01-01")).toEqual(expected);
  });

  it("has no row for a day on which no account counts", async () => {
    await createAccount("one day", [["1990-01-01", "70.00"], ["1990-01-02", "70.00"]], {
      closedDate: "1990-01-02",
    });

    expect(await totalsOn("1990-01-01")).toBeDefined();
    expect(await totalsOn("1990-01-02")).toBeUndefined();
  });
});
