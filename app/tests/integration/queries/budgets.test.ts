import { describe, it, expect, afterEach, beforeEach } from "vitest";
import { eq, inArray, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { accounts, budgetCaps, budgetTotals, transactionCategories, transactions } from "@/drizzle/schema";
import {
  allocatedOn,
  budgetProgressOn,
  budgetTotalProgressOn,
  capsInForceOn,
  getBudgetMonth,
  getBudgetMonths,
  getBudgetProgress,
  getBudgetProgressThrough,
  getBudgets,
  getBudgetTotal,
  getBudgetTotalProgress,
  getEarliestBudgetMonths,
  lockBudgets,
  monthlyShare,
  totalInForceOn,
  type BudgetMonthFigures,
  type BudgetProgress,
} from "@/lib/queries/budgets";
import {
  EXPENSE_TYPE,
  INCOME_TYPE,
  INTERNAL_TRANSFER_TYPE,
  REFUND_TYPE,
  WORK_EXPENSE_TYPE,
} from "@/lib/constants/reference-ids";
import { deleteTestAccounts } from "../account-cleanup";
import { gate } from "../blocked-sessions";

// Issue #542: the budget_caps table, the one place its "in force" rule is
// written (ADR 0008), and the Budget tab's reads. Every history here is
// inserted by hand, so a test can place a change in any month. Dated in 2020
// (1990 where a test needs the earliest change), outside the mock-data window,
// on categories this file creates and deletes. Deleting a category cascades to
// its rows, which is also how each test cleans up.

const createdCategoryIds: number[] = [];
const createdAccountIds: number[] = [];
const createdTotalIds: number[] = [];

afterEach(async () => {
  // Taken first, so a cleanup that fails isn't repeated after the next test.
  const categoryIds = createdCategoryIds.splice(0);
  if (createdTotalIds.length > 0) {
    await db.delete(budgetTotals).where(inArray(budgetTotals.budgetTotalId, createdTotalIds));
    createdTotalIds.length = 0;
  }
  // Transactions first: their category foreign key is ON DELETE RESTRICT.
  await deleteTestAccounts(createdAccountIds);
  if (categoryIds.length === 0) return;
  await db
    .delete(transactionCategories)
    .where(inArray(transactionCategories.transactionCategoryId, categoryIds));
});

async function createCategory(name = "Budget Caps Test"): Promise<number> {
  const [row] = await db
    .insert(transactionCategories)
    .values({ transactionCategory: name })
    .returning({ id: transactionCategories.transactionCategoryId });
  createdCategoryIds.push(row.id);
  return row.id;
}

type Change = { startsOn: string; period: string | null; amount: string | null };

async function insertCap(categoryId: number, change: Change) {
  await db.insert(budgetCaps).values({ transactionCategoryId: categoryId, ...change });
}

const set = (startsOn: string, period: string, amount: string): Change => ({ startsOn, period, amount });
const stop = (startsOn: string): Change => ({ startsOn, period: null, amount: null });

type InForce = { transaction_category_id: number; starts_on: string; period: string | null; amount: string | null };

/** The rows capsInForceOn() gives for these categories on a date, by category. */
async function inForceOn(date: string, categoryIds: number[]): Promise<InForce[]> {
  const result = await db.execute<InForce>(sql`
    SELECT c.transaction_category_id, c.starts_on::text AS starts_on, c.period, c.amount::text AS amount
    FROM ${capsInForceOn(sql`${date}`)} c
    WHERE c.transaction_category_id IN (${sql.join(categoryIds.map((id) => sql`${id}`), sql`, `)})
    ORDER BY c.transaction_category_id
  `);
  return result.rows;
}

/** The cap in force for one category on a date, or undefined when it has no row yet. */
async function capOn(date: string, categoryId: number): Promise<InForce | undefined> {
  const rows = await inForceOn(date, [categoryId]);
  expect(rows.length).toBeLessThanOrEqual(1);
  return rows[0];
}

describe("capsInForceOn()", () => {
  it("gives no row for a category with no changes", async () => {
    const category = await createCategory();
    expect(await capOn("2020-06-15", category)).toBeUndefined();
  });

  it("puts a cap in force from its month's first day, and not the day before", async () => {
    const category = await createCategory();
    await insertCap(category, set("2020-03-01", "month", "600.00"));

    expect(await capOn("2020-02-29", category)).toBeUndefined();
    expect(await capOn("2020-03-01", category)).toMatchObject({
      starts_on: "2020-03-01",
      period: "month",
      amount: "600.00",
    });
    // And it carries forward with no further rows.
    expect(await capOn("2021-11-30", category)).toMatchObject({ starts_on: "2020-03-01", amount: "600.00" });
  });

  it("takes the latest change on or before the date, as a period switch does", async () => {
    const category = await createCategory();
    await insertCap(category, set("2020-01-01", "month", "600.00"));
    await insertCap(category, set("2020-04-01", "year", "7000.00"));

    // The last day of a month still sees that month's cap.
    expect(await capOn("2020-03-31", category)).toMatchObject({ period: "month", amount: "600.00" });
    expect(await capOn("2020-04-01", category)).toMatchObject({
      starts_on: "2020-04-01",
      period: "year",
      amount: "7000.00",
    });
  });

  it("reads a stop as a row with no period and no amount", async () => {
    const category = await createCategory();
    await insertCap(category, set("2020-01-01", "month", "600.00"));
    await insertCap(category, stop("2020-03-01"));

    expect(await capOn("2020-03-10", category)).toEqual({
      transaction_category_id: category,
      starts_on: "2020-03-01",
      period: null,
      amount: null,
    });
  });

  it("follows a gap: set, stopped, then set again", async () => {
    const category = await createCategory();
    await insertCap(category, set("2020-01-01", "month", "600.00"));
    await insertCap(category, stop("2020-03-01"));
    await insertCap(category, set("2020-06-01", "month", "450.50"));

    expect(await capOn("2020-02-15", category)).toMatchObject({ starts_on: "2020-01-01", amount: "600.00" });
    expect(await capOn("2020-04-15", category)).toMatchObject({ starts_on: "2020-03-01", amount: null });
    expect(await capOn("2020-06-15", category)).toMatchObject({ starts_on: "2020-06-01", amount: "450.50" });
  });

  it("gives one row per category, each from its own history", async () => {
    const groceries = await createCategory("Budget Caps Test A");
    const dining = await createCategory("Budget Caps Test B");
    await insertCap(groceries, set("2020-01-01", "month", "600.00"));
    await insertCap(groceries, set("2020-05-01", "month", "650.00"));
    await insertCap(dining, set("2020-03-01", "year", "1200.00"));

    expect(await inForceOn("2020-04-15", [groceries, dining])).toEqual([
      { transaction_category_id: groceries, starts_on: "2020-01-01", period: "month", amount: "600.00" },
      { transaction_category_id: dining, starts_on: "2020-03-01", period: "year", amount: "1200.00" },
    ]);
  });

  it("takes a date expression whole, as last month's last day is written", async () => {
    const category = await createCategory();
    await insertCap(category, set("2020-03-01", "month", "600.00"));
    await insertCap(category, set("2020-04-01", "month", "650.00"));

    // Without parentheses around the argument, the cast binds to the 1 alone
    // (`… - 1::date`), and Postgres can't cast an integer to a date.
    const lastDayOfMarch = sql`date_trunc('month', ${"2020-04-15"}::date)::date - 1`;
    const result = await db.execute<{ starts_on: string; amount: string }>(sql`
      SELECT c.starts_on::text AS starts_on, c.amount::text AS amount
      FROM ${capsInForceOn(lastDayOfMarch)} c
      WHERE c.transaction_category_id = ${category}
    `);
    expect(result.rows).toEqual([{ starts_on: "2020-03-01", amount: "600.00" }]);
  });

  it("reads the UNIQUE's index in order, with no sort", async () => {
    // On a near-empty table the planner would pick a sequential or bitmap
    // scan, so both are turned off for this transaction only: the question is
    // whether the index's order serves the DISTINCT ON, not what's cheapest.
    const plan = await db.transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL enable_seqscan = off`);
      await tx.execute(sql`SET LOCAL enable_bitmapscan = off`);
      const result = await tx.execute<{ "QUERY PLAN": string }>(
        sql`EXPLAIN SELECT * FROM ${capsInForceOn(sql`${"2020-06-15"}`)} c`,
      );
      return result.rows.map((row) => row["QUERY PLAN"]).join("\n");
    });
    expect(plan).toContain("budget_caps_category_starts_on_key");
    expect(plan).not.toMatch(/Sort/);
  });
});

describe("budget_caps constraints", () => {
  it("refuses a change that doesn't start on the first of a month", async () => {
    const category = await createCategory();
    await expect(insertCap(category, set("2020-03-15", "month", "600.00"))).rejects.toMatchObject({
      cause: { code: "23514", constraint: "budget_caps_starts_on_month" },
    });
  });

  it("refuses a period without an amount, and an amount without a period", async () => {
    const category = await createCategory();
    await expect(
      insertCap(category, { startsOn: "2020-03-01", period: "month", amount: null })
    ).rejects.toMatchObject({ cause: { code: "23514", constraint: "budget_caps_stop_pair" } });
    await expect(
      insertCap(category, { startsOn: "2020-03-01", period: null, amount: "600.00" })
    ).rejects.toMatchObject({ cause: { code: "23514", constraint: "budget_caps_stop_pair" } });
  });

  it("refuses a period other than month or year", async () => {
    const category = await createCategory();
    await expect(insertCap(category, set("2020-03-01", "week", "600.00"))).rejects.toMatchObject({
      cause: { code: "23514", constraint: "budget_caps_period_check" },
    });
  });

  it("refuses an amount of zero or less", async () => {
    const category = await createCategory();
    for (const amount of ["0", "-1"]) {
      await expect(insertCap(category, set("2020-03-01", "month", amount))).rejects.toMatchObject({
        cause: { code: "23514", constraint: "budget_caps_amount_positive" },
      });
    }
  });

  it("refuses a second change for the same category and month", async () => {
    const category = await createCategory();
    await insertCap(category, set("2020-03-01", "month", "600.00"));
    await expect(insertCap(category, stop("2020-03-01"))).rejects.toMatchObject({
      cause: { code: "23505", constraint: "budget_caps_category_starts_on_key" },
    });
  });

  it("deletes a category's history with the category", async () => {
    const category = await createCategory();
    await insertCap(category, set("2020-01-01", "month", "600.00"));
    await insertCap(category, stop("2020-03-01"));

    await db.delete(transactionCategories).where(eq(transactionCategories.transactionCategoryId, category));
    createdCategoryIds.splice(createdCategoryIds.indexOf(category), 1);

    const left = await db
      .select({ id: budgetCaps.budgetCapId })
      .from(budgetCaps)
      .where(eq(budgetCaps.transactionCategoryId, category));
    expect(left).toEqual([]);
  });
});

/** This month's first day, as CURRENT_DATE gives it. */
async function thisMonthFirst(): Promise<string> {
  const result = await db.execute<{ first: string }>(
    sql`SELECT date_trunc('month', CURRENT_DATE::timestamp)::date::text AS first`
  );
  return result.rows[0].first;
}

describe("getBudgets() (AC1)", () => {
  it("lists the caps in force today by category name, leaving out stops and categories never set", async () => {
    const first = await thisMonthFirst();
    const zulu = await createCategory("Budget Caps Test Zulu");
    const alpha = await createCategory("Budget Caps Test Alpha");
    const stopped = await createCategory("Budget Caps Test Stopped");
    const never = await createCategory("Budget Caps Test Never");
    // Set long ago and carried forward with no further rows.
    await insertCap(zulu, set("2020-01-01", "month", "600.00"));
    // Changed this month: "Since" is this month.
    await insertCap(alpha, set("2020-01-01", "month", "100.00"));
    await insertCap(alpha, set(first, "year", "7200.50"));
    await insertCap(stopped, set("2020-01-01", "month", "50.00"));
    await insertCap(stopped, stop("2021-01-01"));

    const mine = [zulu, alpha, stopped, never];
    const listed = (await getBudgets(first.slice(0, 7))).filter((b) => mine.includes(b.transactionCategoryId));
    expect(listed).toEqual([
      {
        transactionCategoryId: alpha,
        category: "Budget Caps Test Alpha",
        period: "year",
        amount: 7200.5,
        // 7,200.50 / 12 is 600.041…, rounded up to the cent (Issue #554).
        monthlyShare: 600.05,
        since: first,
      },
      {
        transactionCategoryId: zulu,
        category: "Budget Caps Test Zulu",
        period: "month",
        amount: 600,
        monthlyShare: 600,
        since: "2020-01-01",
      },
    ]);
  });

  it("reads the month it's given (Issue #554)", async () => {
    // The page passes the month getBudgetMonth() read, as it does to
    // getBudgetProgress(), so the list and the cards read one month.
    const category = await createCategory();
    await insertCap(category, set("2019-03-01", "month", "600.00"));

    const listed = async (month: string) =>
      (await getBudgets(month)).filter((b) => b.transactionCategoryId === category);
    expect(await listed("2019-02")).toEqual([]);
    expect(await listed("2019-06")).toEqual([
      expect.objectContaining({ amount: 600, monthlyShare: 600, since: "2019-03-01" }),
    ]);
  });
});

describe("getBudgetMonth()", () => {
  it("is CURRENT_DATE's month, its name, and the instant the next month starts in the database's time zone", async () => {
    const { month, label, endsAt } = await getBudgetMonth();

    const expected = await db.execute<{ month: string; label: string; before: string; at: string }>(sql`
      SELECT to_char(CURRENT_DATE, 'YYYY-MM') AS month,
             to_char(CURRENT_DATE, 'FMMonth YYYY') AS label,
             to_char(to_timestamp(${endsAt - 1}::float8 / 1000), 'YYYY-MM') AS before,
             to_char(to_timestamp(${endsAt}::float8 / 1000), 'YYYY-MM-DD HH24:MI:SS.MS') AS at
    `);
    const row = expected.rows[0];
    expect(month).toBe(row.month);
    expect(label).toBe(row.label);
    expect(label).toMatch(/^[A-Z][a-z]+ \d{4}$/);
    // A millisecond before endsAt is still this month; endsAt is midnight on
    // the next month's first day.
    expect(row.before).toBe(month);
    const [y, m] = month.split("-").map(Number);
    const next = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`;
    expect(row.at).toBe(`${next}-01 00:00:00.000`);
    expect(endsAt).toBeGreaterThan(Date.now());
  });
});

// Issue #543: what each budget in force has spent in its current period.
// Accounts and transactions are made as accounting.test.ts makes them, on an
// account this file creates, so no seeded row is counted.

const TYPE_CASH = 1; // account_types row guaranteed by vitest-setup.ts

async function createAccount(): Promise<number> {
  const [row] = await db
    .insert(accounts)
    .values({ accountName: "Budget Progress Test Acct", accountTypeId: TYPE_CASH })
    .returning({ accountId: accounts.accountId });
  createdAccountIds.push(row.accountId);
  return row.accountId;
}

async function insertTxn(
  accountId: number,
  categoryId: number,
  date: string,
  amount: string,
  typeId: number = EXPENSE_TYPE.id,
) {
  await db.insert(transactions).values({
    transactionDescription: "budget progress txn",
    transactionDate: date,
    accountId,
    amount,
    transactionTypeId: typeId,
    transactionCategoryId: categoryId,
  });
}

/** budgetProgressOn() for a date, cut to these categories and ordered by id. */
async function progressOn(date: string, categoryIds: number[]): Promise<BudgetProgress[]> {
  const rows = await budgetProgressOn(sql`${date}`);
  return rows
    .filter((r) => categoryIds.includes(r.transactionCategoryId))
    .sort((a, b) => a.transactionCategoryId - b.transactionCategoryId);
}

describe("budgetProgressOn() (AC2)", () => {
  it("counts the month's Expense minus its Refund, later-dated rows included, and nothing else", async () => {
    const account = await createAccount();
    const groceries = await createCategory("Budget Progress Test Groceries");
    const unbudgeted = await createCategory("Budget Progress Test Unbudgeted");
    await insertCap(groceries, set("2020-01-01", "month", "600.00"));

    await insertTxn(account, groceries, "2020-03-01", "-100.00");
    // After the date asked about, but in its month.
    await insertTxn(account, groceries, "2020-03-31", "-50.00");
    await insertTxn(account, groceries, "2020-03-10", "30.00", REFUND_TYPE.id);
    // Outside the month.
    await insertTxn(account, groceries, "2020-02-29", "-1000.00");
    await insertTxn(account, groceries, "2020-04-01", "-1000.00");
    // Other types.
    await insertTxn(account, groceries, "2020-03-12", "-1000.00", WORK_EXPENSE_TYPE.id);
    await insertTxn(account, groceries, "2020-03-13", "-1000.00", INTERNAL_TRANSFER_TYPE.id);
    // Another category.
    await insertTxn(account, unbudgeted, "2020-03-14", "-1000.00");

    expect(await progressOn("2020-03-15", [groceries, unbudgeted])).toEqual([
      {
        transactionCategoryId: groceries,
        category: "Budget Progress Test Groceries",
        period: "month",
        cap: 600,
        actual: 120,
      },
    ]);
  });

  it("takes amounts as magnitudes, whichever sign they were stored with", async () => {
    const account = await createAccount();
    const category = await createCategory();
    await insertCap(category, set("2020-01-01", "month", "600.00"));
    await insertTxn(account, category, "2020-03-02", "-40.25");
    await insertTxn(account, category, "2020-03-03", "10.50");
    await insertTxn(account, category, "2020-03-04", "-5.00", REFUND_TYPE.id);
    await insertTxn(account, category, "2020-03-05", "2.25", REFUND_TYPE.id);

    const [row] = await progressOn("2020-03-15", [category]);
    expect(row.actual).toBe(43.5);
  });

  it("counts the calendar year for a yearly budget", async () => {
    const account = await createAccount();
    const category = await createCategory();
    await insertCap(category, set("2020-01-01", "year", "7200.00"));
    await insertTxn(account, category, "2020-01-01", "-100.00");
    await insertTxn(account, category, "2020-12-31", "-200.00");
    await insertTxn(account, category, "2019-12-31", "-1000.00");
    await insertTxn(account, category, "2021-01-01", "-1000.00");

    expect(await progressOn("2020-03-15", [category])).toEqual([
      expect.objectContaining({ period: "year", cap: 7200, actual: 300 }),
    ]);
  });

  it("counts the whole calendar year for a yearly cap that started after January", async () => {
    const account = await createAccount();
    const added = await createCategory("Budget Progress Test Added In March");
    const switched = await createCategory("Budget Progress Test Switched In March");
    await insertCap(added, set("2020-03-01", "year", "7200.00"));
    await insertCap(switched, set("2020-01-01", "month", "600.00"));
    await insertCap(switched, set("2020-03-01", "year", "7200.00"));
    for (const category of [added, switched]) {
      // Before the cap started, but in its year.
      await insertTxn(account, category, "2020-01-15", "-100.00");
      await insertTxn(account, category, "2020-03-02", "-200.00");
    }

    expect(await progressOn("2020-03-15", [added, switched])).toEqual([
      expect.objectContaining({ transactionCategoryId: added, period: "year", actual: 300 }),
      expect.objectContaining({ transactionCategoryId: switched, period: "year", actual: 300 }),
    ]);
  });

  it("judges the period by the cap in force on the date, not an earlier month's", async () => {
    const account = await createAccount();
    const category = await createCategory();
    await insertCap(category, set("2020-01-01", "month", "600.00"));
    await insertCap(category, set("2020-03-01", "month", "650.00"));
    await insertTxn(account, category, "2020-03-02", "-700.00");

    expect(await progressOn("2020-03-15", [category])).toEqual([
      expect.objectContaining({ cap: 650, actual: 700 }),
    ]);
    expect(await progressOn("2020-02-15", [category])).toEqual([
      expect.objectContaining({ cap: 600, actual: 0 }),
    ]);
  });

  it("leaves out a stopped budget, and gives 0 for a budget with nothing spent", async () => {
    const account = await createAccount();
    const stopped = await createCategory("Budget Progress Test Stopped");
    const idle = await createCategory("Budget Progress Test Idle");
    await insertCap(stopped, set("2020-01-01", "month", "600.00"));
    await insertCap(stopped, stop("2020-03-01"));
    await insertTxn(account, stopped, "2020-03-02", "-100.00");
    await insertCap(idle, set("2020-01-01", "month", "50.00"));

    expect(await progressOn("2020-03-15", [stopped, idle])).toEqual([
      expect.objectContaining({ transactionCategoryId: idle, cap: 50, actual: 0 }),
    ]);
  });

  it("gives the negative net when refunds exceed spending (AC6)", async () => {
    const account = await createAccount();
    const category = await createCategory();
    await insertCap(category, set("2020-01-01", "month", "600.00"));
    await insertTxn(account, category, "2020-03-02", "20.00", REFUND_TYPE.id);

    expect(await progressOn("2020-03-15", [category])).toEqual([
      expect.objectContaining({ cap: 600, actual: -20 }),
    ]);
  });
});

describe("getBudgetProgress() (AC2)", () => {
  it("reads the budgets in force on CURRENT_DATE and this period's spending", async () => {
    // Both read in one statement, so they can't fall either side of a month's
    // turn; the call below still can, as getBudgets()'s case can.
    const { first, today } = (
      await db.execute<{ first: string; today: string }>(sql`
        SELECT date_trunc('month', CURRENT_DATE::timestamp)::date::text AS first,
               CURRENT_DATE::text AS today
      `)
    ).rows[0];
    const account = await createAccount();
    const category = await createCategory("Budget Progress Test Today");
    await insertCap(category, set(first, "month", "300.00"));
    await insertTxn(account, category, today, "-75.40");

    const mine = (await getBudgetProgress()).filter((r) => r.transactionCategoryId === category);
    expect(mine).toEqual([
      {
        transactionCategoryId: category,
        category: "Budget Progress Test Today",
        period: "month",
        cap: 300,
        actual: 75.4,
      },
    ]);
  });

  it("reads the month it's given, the same as any day in it", async () => {
    // The page passes the month getBudgetMonth() read, so the card's labels and
    // figures can't fall either side of a month's turn. A cap starts on a
    // month's first day, so that day has the same caps and windows as the rest.
    const account = await createAccount();
    const monthly = await createCategory();
    const yearly = await createCategory();
    await insertCap(monthly, set("2020-01-01", "month", "600.00"));
    await insertCap(monthly, set("2020-03-01", "month", "650.00"));
    await insertCap(yearly, set("2020-03-01", "year", "5000.00"));
    await insertTxn(account, monthly, "2020-03-31", "-40.00");
    await insertTxn(account, monthly, "2020-02-29", "-99.00");
    await insertTxn(account, yearly, "2020-01-02", "-300.00");
    await insertTxn(account, yearly, "2021-01-01", "-99.00");

    const mine = (rows: BudgetProgress[]) =>
      rows
        .filter((r) => r.transactionCategoryId === monthly || r.transactionCategoryId === yearly)
        .sort((a, b) => a.transactionCategoryId - b.transactionCategoryId);
    const given = mine(await getBudgetProgress("2020-03"));
    expect(given).toEqual(await progressOn("2020-03-31", [monthly, yearly]).then(mine));
    expect(given).toEqual([
      expect.objectContaining({ transactionCategoryId: monthly, cap: 650, actual: 40 }),
      expect.objectContaining({ transactionCategoryId: yearly, cap: 5000, actual: 300 }),
    ]);
  });
});

// Issue #544: how an earlier month stood at its end. Each budget is judged by
// the cap in force in that month; a monthly one on the month's spending, a
// yearly one on its year to date (January 1 through the month's last day).

/** getBudgetProgressThrough() for a month, cut to these categories and ordered by id. */
async function progressThrough(month: string, categoryIds: number[]): Promise<BudgetProgress[]> {
  const rows = await getBudgetProgressThrough(month);
  return rows
    .filter((r) => categoryIds.includes(r.transactionCategoryId))
    .sort((a, b) => a.transactionCategoryId - b.transactionCategoryId);
}

describe("budgetProgressOn() with an end (AC2, AC8)", () => {
  it("counts a monthly budget's month and a yearly budget's year up to the end, and nothing from it on", async () => {
    const account = await createAccount();
    const monthly = await createCategory("Budget Progress Test Monthly");
    const yearly = await createCategory("Budget Progress Test Yearly");
    await insertCap(monthly, set("2020-01-01", "month", "600.00"));
    await insertCap(yearly, set("2020-01-01", "year", "7200.00"));
    for (const category of [monthly, yearly]) {
      await insertTxn(account, category, "2019-12-31", "-1000.00");
      await insertTxn(account, category, "2020-01-01", "-1.00");
      await insertTxn(account, category, "2020-02-29", "-10.00");
      await insertTxn(account, category, "2020-03-01", "-100.00");
      await insertTxn(account, category, "2020-03-31", "-200.00");
      // From the end on.
      await insertTxn(account, category, "2020-04-01", "-1000.00");
      await insertTxn(account, category, "2020-12-31", "-1000.00");
    }

    const rows = await budgetProgressOn(sql`${"2020-03-01"}`, sql`${"2020-04-01"}`);
    const mine = rows
      .filter((r) => r.transactionCategoryId === monthly || r.transactionCategoryId === yearly)
      .sort((a, b) => a.transactionCategoryId - b.transactionCategoryId);
    expect(mine).toEqual([
      expect.objectContaining({ transactionCategoryId: monthly, period: "month", cap: 600, actual: 300 }),
      expect.objectContaining({ transactionCategoryId: yearly, period: "year", cap: 7200, actual: 311 }),
    ]);
  });

  it("without an end, still counts the whole year, later-dated spending included", async () => {
    const account = await createAccount();
    const category = await createCategory();
    await insertCap(category, set("2020-01-01", "year", "7200.00"));
    await insertTxn(account, category, "2020-02-01", "-100.00");
    await insertTxn(account, category, "2020-11-30", "-200.00");

    expect(await progressOn("2020-03-01", [category])).toEqual([
      expect.objectContaining({ period: "year", actual: 300 }),
    ]);
  });
});

describe("getBudgetProgressThrough() (AC2, AC3, AC4)", () => {
  it("judges each earlier month on its own spending, and a yearly budget on its year to date", async () => {
    const account = await createAccount();
    const monthly = await createCategory("Budget Progress Test Monthly");
    const yearly = await createCategory("Budget Progress Test Yearly");
    await insertCap(monthly, set("2020-01-01", "month", "600.00"));
    await insertCap(monthly, set("2020-03-01", "month", "650.00"));
    await insertCap(yearly, set("2020-01-01", "year", "7000.00"));
    await insertCap(yearly, set("2020-03-01", "year", "7200.00"));
    for (const category of [monthly, yearly]) {
      await insertTxn(account, category, "2020-01-31", "-1.00");
      await insertTxn(account, category, "2020-02-01", "-10.00");
      await insertTxn(account, category, "2020-02-29", "-20.00");
      await insertTxn(account, category, "2020-03-01", "-100.00");
      await insertTxn(account, category, "2020-03-31", "-200.00");
      await insertTxn(account, category, "2020-04-01", "-1000.00");
    }

    expect(await progressThrough("2020-02", [monthly, yearly])).toEqual([
      expect.objectContaining({ transactionCategoryId: monthly, period: "month", cap: 600, actual: 30 }),
      expect.objectContaining({ transactionCategoryId: yearly, period: "year", cap: 7000, actual: 31 }),
    ]);
    expect(await progressThrough("2020-03", [monthly, yearly])).toEqual([
      expect.objectContaining({ transactionCategoryId: monthly, period: "month", cap: 650, actual: 300 }),
      expect.objectContaining({ transactionCategoryId: yearly, period: "year", cap: 7200, actual: 331 }),
    ]);
  });

  it("counts a yearly cap's year from January 1, though the cap started in March", async () => {
    const account = await createAccount();
    const category = await createCategory("Budget Progress Test Added In March");
    await insertCap(category, set("2020-03-01", "year", "7200.00"));
    await insertTxn(account, category, "2020-01-15", "-100.00");
    await insertTxn(account, category, "2020-03-02", "-200.00");
    await insertTxn(account, category, "2019-12-31", "-1000.00");

    expect(await progressThrough("2020-03", [category])).toEqual([
      expect.objectContaining({ period: "year", cap: 7200, actual: 300 }),
    ]);
  });

  it("leaves out a yearly cap set later in the year", async () => {
    const account = await createAccount();
    const category = await createCategory("Budget Progress Test Added In July");
    await insertCap(category, set("2020-07-01", "year", "7200.00"));
    await insertTxn(account, category, "2020-03-02", "-200.00");

    expect(await progressThrough("2020-03", [category])).toEqual([]);
    expect(await progressThrough("2020-07", [category])).toEqual([
      expect.objectContaining({ period: "year", actual: 200 }),
    ]);
  });

  it("keeps an earlier month's figures through a later add, edit and stop", async () => {
    const account = await createAccount();
    const edited = await createCategory("Budget Progress Test Edited");
    const stopped = await createCategory("Budget Progress Test Stopped");
    const added = await createCategory("Budget Progress Test Added");
    await insertCap(edited, set("2020-01-01", "month", "600.00"));
    await insertCap(stopped, set("2020-01-01", "year", "5000.00"));
    for (const category of [edited, stopped, added]) {
      await insertTxn(account, category, "2020-03-10", "-100.00");
    }
    const mine = [edited, stopped, added];
    const before = await progressThrough("2020-03", mine);
    expect(before).toEqual([
      expect.objectContaining({ transactionCategoryId: edited, period: "month", cap: 600, actual: 100 }),
      expect.objectContaining({ transactionCategoryId: stopped, period: "year", cap: 5000, actual: 100 }),
    ]);

    await insertCap(edited, set("2020-04-01", "year", "9000.00"));
    await insertCap(stopped, stop("2020-04-01"));
    await insertCap(added, set("2020-04-01", "month", "50.00"));

    expect(await progressThrough("2020-03", mine)).toEqual(before);
  });

  it("gives no row for a month in which no budget was in force", async () => {
    const category = await createCategory();
    await insertCap(category, set("2020-01-01", "month", "600.00"));
    await insertCap(category, stop("2020-03-01"));
    await insertCap(category, set("2020-06-01", "month", "450.50"));

    expect(await progressThrough("2020-04", [category])).toEqual([]);
    expect(await progressThrough("2020-06", [category])).toEqual([
      expect.objectContaining({ cap: 450.5, actual: 0 }),
    ]);
  });
});

// Issue #560: the same reading for every month of a span, in one query, for the
// chart of a budget month by month.

/** getBudgetMonths() for a span, cut to these categories, in the order it gives. */
async function monthsOf(from: string, to: string, categoryIds: number[]): Promise<BudgetMonthFigures[]> {
  const rows = await getBudgetMonths(from, to);
  return rows.filter((r) => categoryIds.includes(r.transactionCategoryId));
}

/** Each row as "2020-02 month 600: 30", for a case about one category. */
const figures = (rows: BudgetMonthFigures[]) =>
  rows.map((r) => `${r.month} ${r.period} ${r.cap}: ${r.actual}`);

describe("getBudgetMonths() (#560 AC2)", () => {
  it("counts a monthly budget's month and a yearly budget's year to date, to each month's edges", async () => {
    const account = await createAccount();
    const monthly = await createCategory("Budget Months Test Monthly");
    const yearly = await createCategory("Budget Months Test Yearly");
    await insertCap(monthly, set("2020-01-01", "month", "600.00"));
    await insertCap(yearly, set("2020-01-01", "year", "7200.00"));
    for (const category of [monthly, yearly]) {
      await insertTxn(account, category, "2020-01-31", "-1.00");
      await insertTxn(account, category, "2020-02-01", "-10.00");
      await insertTxn(account, category, "2020-02-29", "-20.00");
      await insertTxn(account, category, "2020-03-01", "-100.00");
      await insertTxn(account, category, "2020-03-31", "-200.00");
      await insertTxn(account, category, "2020-04-01", "-1000.00");
    }

    const row = { transactionCategoryId: monthly, category: "Budget Months Test Monthly", period: "month", cap: 600 };
    expect(await monthsOf("2020-01", "2020-03", [monthly])).toEqual([
      { ...row, month: "2020-01", actual: 1 },
      { ...row, month: "2020-02", actual: 30 },
      { ...row, month: "2020-03", actual: 300 },
    ]);
    expect(figures(await monthsOf("2020-01", "2020-03", [yearly]))).toEqual([
      "2020-01 year 7200: 1",
      "2020-02 year 7200: 31",
      "2020-03 year 7200: 331",
    ]);
  });

  it("starts a yearly budget over in January, and leaves out a transaction dated later in the year", async () => {
    const account = await createAccount();
    const category = await createCategory();
    await insertCap(category, set("2020-01-01", "year", "7200.00"));
    await insertTxn(account, category, "2020-11-30", "-100.00");
    await insertTxn(account, category, "2020-12-31", "-200.00");
    await insertTxn(account, category, "2021-01-01", "-5.00");
    await insertTxn(account, category, "2021-06-15", "-1000.00");

    expect(figures(await monthsOf("2020-11", "2021-02", [category]))).toEqual([
      "2020-11 year 7200: 100",
      "2020-12 year 7200: 300",
      "2021-01 year 7200: 5",
      "2021-02 year 7200: 5",
    ]);
  });

  it("counts January's spending for a yearly cap that started in March", async () => {
    const account = await createAccount();
    const category = await createCategory();
    await insertCap(category, set("2020-03-01", "year", "7200.00"));
    await insertTxn(account, category, "2019-12-31", "-1000.00");
    await insertTxn(account, category, "2020-01-15", "-100.00");
    await insertTxn(account, category, "2020-03-02", "-200.00");

    // Nor is there a row before the budget existed.
    expect(figures(await monthsOf("2020-01", "2020-04", [category]))).toEqual([
      "2020-03 year 7200: 300",
      "2020-04 year 7200: 300",
    ]);
  });

  it("counts Expense minus Refund in the budget's own category, and no other type", async () => {
    const account = await createAccount();
    const category = await createCategory("Budget Months Test Budgeted");
    const other = await createCategory("Budget Months Test Other");
    await insertCap(category, set("2020-01-01", "month", "600.00"));
    await insertTxn(account, category, "2020-03-02", "-100.25");
    await insertTxn(account, category, "2020-03-10", "30.00", REFUND_TYPE.id);
    await insertTxn(account, category, "2020-03-12", "-1000.00", WORK_EXPENSE_TYPE.id);
    await insertTxn(account, category, "2020-03-13", "-1000.00", INTERNAL_TRANSFER_TYPE.id);
    await insertTxn(account, category, "2020-03-14", "1000.00", INCOME_TYPE.id);
    await insertTxn(account, other, "2020-03-15", "-1000.00");

    expect(figures(await monthsOf("2020-03", "2020-03", [category, other]))).toEqual([
      "2020-03 month 600: 70.25",
    ]);
  });

  it("goes negative when refunds exceed spending, and gives 0 for a month with nothing spent", async () => {
    const account = await createAccount();
    const category = await createCategory();
    await insertCap(category, set("2020-01-01", "month", "600.00"));
    await insertTxn(account, category, "2020-03-02", "20.00", REFUND_TYPE.id);

    expect(figures(await monthsOf("2020-02", "2020-03", [category]))).toEqual([
      "2020-02 month 600: 0",
      "2020-03 month 600: -20",
    ]);
  });

  it("takes each month's own cap through a change, a stop and a restart, with no row while stopped", async () => {
    const category = await createCategory();
    await insertCap(category, set("2020-01-01", "month", "600.00"));
    await insertCap(category, set("2020-03-01", "month", "650.50"));
    await insertCap(category, stop("2020-04-01"));
    await insertCap(category, set("2020-06-01", "month", "500.00"));

    expect(figures(await monthsOf("2020-02", "2020-07", [category]))).toEqual([
      "2020-02 month 600: 0",
      "2020-03 month 650.5: 0",
      "2020-06 month 500: 0",
      "2020-07 month 500: 0",
    ]);
  });

  it("keeps each month on its own period's window when a monthly budget turns yearly", async () => {
    const account = await createAccount();
    const category = await createCategory();
    await insertCap(category, set("2020-01-01", "month", "600.00"));
    await insertCap(category, set("2020-03-01", "year", "7200.00"));
    await insertTxn(account, category, "2020-01-15", "-100.00");
    await insertTxn(account, category, "2020-02-15", "-20.00");
    await insertTxn(account, category, "2020-03-15", "-3.00");

    expect(figures(await monthsOf("2020-01", "2020-03", [category]))).toEqual([
      "2020-01 month 600: 100",
      "2020-02 month 600: 20",
      "2020-03 year 7200: 123",
    ]);
  });

  it("agrees with getBudgetProgressThrough() in every month", async () => {
    const account = await createAccount();
    const monthly = await createCategory("Budget Months Test Monthly");
    const yearly = await createCategory("Budget Months Test Yearly");
    const switched = await createCategory("Budget Months Test Switched");
    const mine = [monthly, yearly, switched];
    await insertCap(monthly, set("2019-11-01", "month", "600.00"));
    await insertCap(monthly, stop("2020-02-01"));
    await insertCap(yearly, set("2019-12-01", "year", "7200.00"));
    await insertCap(switched, set("2019-11-01", "year", "900.00"));
    await insertCap(switched, set("2020-01-01", "month", "75.00"));
    for (const category of mine) {
      for (const [i, date] of ["2019-10-31", "2019-11-01", "2019-12-31", "2020-01-01", "2020-02-29"].entries()) {
        await insertTxn(account, category, date, `-${10 ** i}.00`);
      }
    }

    const rows = await monthsOf("2019-11", "2020-02", mine);
    // monthly has 3 months, yearly 3, switched 4.
    expect(rows).toHaveLength(10);
    for (const month of ["2019-11", "2019-12", "2020-01", "2020-02"]) {
      const inMonth = rows
        .filter((r) => r.month === month)
        .sort((a, b) => a.transactionCategoryId - b.transactionCategoryId);
      expect(inMonth).toEqual((await progressThrough(month, mine)).map((r) => ({ month, ...r })));
    }
  });

  it("gives the rows by month, then category name", async () => {
    const zulu = await createCategory("Budget Months Test Zulu");
    const alpha = await createCategory("Budget Months Test Alpha");
    for (const category of [zulu, alpha]) {
      await insertCap(category, set("2019-12-01", "month", "600.00"));
    }

    const rows = await monthsOf("2019-12", "2020-01", [zulu, alpha]);
    expect(rows.map((r) => [r.month, r.transactionCategoryId])).toEqual([
      ["2019-12", alpha],
      ["2019-12", zulu],
      ["2020-01", alpha],
      ["2020-01", zulu],
    ]);
  });

  it("keeps the last month in a time zone whose clocks skip a month's first midnight", async () => {
    // Paraguay's went from 00:00 to 01:00 on 2017-10-01.
    const category = await createCategory();
    await insertCap(category, set("2017-08-01", "month", "600.00"));

    const rows = await db.transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL TIME ZONE 'America/Asuncion'`);
      return getBudgetMonths("2017-08", "2017-12", tx);
    });
    expect(rows.filter((r) => r.transactionCategoryId === category).map((r) => r.month)).toEqual([
      "2017-08",
      "2017-09",
      "2017-10",
      "2017-11",
      "2017-12",
    ]);
  });
});

describe("getEarliestBudgetMonths() (#544 AC4; #555 AC6, AC7)", () => {
  it("is the month of the earliest change, a stop or a cap", async () => {
    // Well before any other test's history, so this change is the earliest.
    const category = await createCategory();
    await insertCap(category, set("1990-02-01", "month", "600.00"));
    await insertCap(category, stop("1990-05-01"));

    expect(await getEarliestBudgetMonths()).toEqual({ any: "1990-02", categories: "1990-02" });
  });

  // Issue #555: the rest run on an emptied history inside a transaction that's
  // always rolled back. Another session's budgets may be on this database, and
  // budget_totals has no category to cascade from, so a total left behind
  // before 1990-02 would turn the case above red on every later run.
  async function onEmptyHistory(
    fill: (tx: Parameters<Parameters<typeof db.transaction>[0]>[0]) => Promise<void>,
  ) {
    const rolledBack = new Error("rolled back");
    let months: Awaited<ReturnType<typeof getEarliestBudgetMonths>> | undefined;
    await expect(
      db.transaction(async (tx) => {
        await tx.execute(sql`DELETE FROM budget_caps`);
        await tx.execute(sql`DELETE FROM budget_totals`);
        await fill(tx);
        months = await getEarliestBudgetMonths(tx);
        throw rolledBack;
      }),
    ).rejects.toBe(rolledBack);
    return months;
  }

  it("is null with no budget history", async () => {
    expect(await onEmptyHistory(async () => {})).toEqual({ any: null, categories: null });
  });

  it("takes the earlier of a total's change and a cap's for any, and a cap's for categories (AC7)", async () => {
    const category = await createCategory();
    const months = await onEmptyHistory(async (tx) => {
      await tx.insert(budgetTotals).values({ startsOn: "1990-01-01", amount: "3000.00" });
      await tx.insert(budgetCaps).values({ transactionCategoryId: category, ...set("1990-03-01", "month", "600.00") });
    });
    expect(months).toEqual({ any: "1990-01", categories: "1990-03" });
  });

  it("has a month for any and none for categories with only a total in the history (AC6)", async () => {
    const months = await onEmptyHistory(async (tx) => {
      await tx.insert(budgetTotals).values({ startsOn: "1990-01-01", amount: "3000.00" });
      await tx.insert(budgetTotals).values({ startsOn: "1990-04-01", amount: null });
    });
    expect(months).toEqual({ any: "1990-01", categories: null });
  });
});

// Issue #554: the monthly total, dated changes in budget_totals (ADR 0009),
// and the share of it each category budget takes. The history here is in 2019,
// which no other test's budgets reach, so allocated in 2019 is exactly this
// file's caps. budget_totals has no category to cascade from, so each test's
// rows are deleted by id after it. Nothing seeds it either, so each suite that
// reads it empties it first (CLAUDE.md): a total a dev:verify walk-through
// saved, or one a killed run left (afterEach doesn't run then), would sit in
// the months these tests read.

async function clearTotals() {
  await db.execute(sql`DELETE FROM budget_totals`);
}

/**
 * The caps a killed run left before 2020, which every 2019 allocated read
 * would count. Only this file's tests date one that early, and each deletes
 * its own after it, so any there now is a leftover; a walk-through can't.
 */
async function clearCapsBefore2020() {
  await db.execute(sql`DELETE FROM budget_caps WHERE starts_on < '2020-01-01'`);
}

async function insertTotal(startsOn: string, amount: string | null): Promise<number> {
  const [row] = await db
    .insert(budgetTotals)
    .values({ startsOn, amount })
    .returning({ id: budgetTotals.budgetTotalId });
  createdTotalIds.push(row.id);
  return row.id;
}

/** The row totalInForceOn() gives on a date: none, or one. */
async function totalOn(date: string): Promise<{ starts_on: string; amount: string | null }[]> {
  const result = await db.execute<{ starts_on: string; amount: string | null }>(sql`
    SELECT t.starts_on::text AS starts_on, t.amount::text AS amount
    FROM ${totalInForceOn(sql`${date}`)} t
  `);
  return result.rows;
}

describe("budget_totals constraints", () => {
  beforeEach(clearTotals);

  it("refuses a change that doesn't start on the first of a month", async () => {
    await expect(insertTotal("2019-03-15", "3000.00")).rejects.toMatchObject({
      cause: { code: "23514", constraint: "budget_totals_starts_on_month" },
    });
  });

  it("refuses an amount of zero or less", async () => {
    for (const amount of ["0", "-1"]) {
      await expect(insertTotal("2019-03-01", amount)).rejects.toMatchObject({
        cause: { code: "23514", constraint: "budget_totals_amount_positive" },
      });
    }
  });

  it("refuses a second change for the same month, and takes a stop with no amount", async () => {
    await insertTotal("2019-03-01", "3000.00");
    await expect(insertTotal("2019-03-01", null)).rejects.toMatchObject({
      cause: { code: "23505", constraint: "budget_totals_starts_on_key" },
    });
    await expect(insertTotal("2019-04-01", null)).resolves.toEqual(expect.any(Number));
  });
});

describe("totalInForceOn()", () => {
  beforeEach(clearTotals);

  it("gives no row before the first change", async () => {
    await insertTotal("2019-03-01", "3000.00");
    expect(await totalOn("2019-02-28")).toEqual([]);
  });

  it("puts a total in force from its month's first day, and carries it forward", async () => {
    await insertTotal("2019-03-01", "3000.00");

    expect(await totalOn("2019-03-01")).toEqual([{ starts_on: "2019-03-01", amount: "3000.00" }]);
    expect(await totalOn("2019-11-30")).toEqual([{ starts_on: "2019-03-01", amount: "3000.00" }]);
  });

  it("takes the latest change on or before the date, so an earlier month keeps its total", async () => {
    await insertTotal("2019-01-01", "3000.00");
    await insertTotal("2019-04-01", "3500.00");

    expect(await totalOn("2019-03-31")).toEqual([{ starts_on: "2019-01-01", amount: "3000.00" }]);
    expect(await totalOn("2019-04-01")).toEqual([{ starts_on: "2019-04-01", amount: "3500.00" }]);
  });

  it("reads a stop as a row with no amount, and follows a gap", async () => {
    await insertTotal("2019-01-01", "3000.00");
    await insertTotal("2019-03-01", null);
    await insertTotal("2019-06-01", "2500.50");

    expect(await totalOn("2019-04-15")).toEqual([{ starts_on: "2019-03-01", amount: null }]);
    expect(await totalOn("2019-06-15")).toEqual([{ starts_on: "2019-06-01", amount: "2500.50" }]);
  });

  it("reads the UNIQUE's index backward, with no sort", async () => {
    // As capsInForceOn()'s case: scans that would win on a near-empty table
    // are turned off, since the question is whether the index serves the order.
    const plan = await db.transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL enable_seqscan = off`);
      await tx.execute(sql`SET LOCAL enable_bitmapscan = off`);
      const result = await tx.execute<{ "QUERY PLAN": string }>(
        sql`EXPLAIN SELECT * FROM ${totalInForceOn(sql`${"2019-06-15"}`)} t`,
      );
      return result.rows.map((row) => row["QUERY PLAN"]).join("\n");
    });
    expect(plan).toContain("budget_totals_starts_on_key");
    expect(plan).not.toMatch(/Sort/);
  });
});

describe("monthlyShare()", () => {
  /** A budget's share, from a row shaped like capsInForceOn()'s. */
  async function shareOf(period: string, amount: string): Promise<string> {
    const result = await db.execute<{ share: string }>(sql`
      SELECT (${monthlyShare("c")})::text AS share
      FROM (SELECT ${period}::text AS period, ${amount}::numeric(15,2) AS amount) c
    `);
    return result.rows[0].share;
  }

  it("is a monthly budget's cap", async () => {
    expect(await shareOf("month", "600.00")).toBe("600.00");
  });

  it("is a yearly budget's cap divided by 12, rounded up to the cent", async () => {
    expect(await shareOf("year", "1000.00")).toBe("83.34");
    expect(await shareOf("year", "0.01")).toBe("0.01");
    expect(await shareOf("year", "9999999999999.99")).toBe("833333333333.34");
  });

  it("isn't rounded up when the cap divides into whole cents", async () => {
    expect(await shareOf("year", "1200.00")).toBe("100.00");
    expect(await shareOf("year", "0.12")).toBe("0.01");
  });
});

describe("allocatedOn()", () => {
  beforeEach(clearCapsBefore2020);

  async function allocated(date: string): Promise<string> {
    const result = await db.execute<{ allocated: string }>(
      sql`SELECT (${allocatedOn(sql`${date}`)})::text AS allocated`,
    );
    return result.rows[0].allocated;
  }

  it("sums the shares of the caps in force, leaving out stops and caps not yet started", async () => {
    const monthly = await createCategory();
    const yearly = await createCategory();
    const stopped = await createCategory();
    const later = await createCategory();
    await insertCap(monthly, set("2019-01-01", "month", "600.00"));
    await insertCap(yearly, set("2019-02-01", "year", "1000.00"));
    await insertCap(stopped, set("2019-01-01", "month", "50.00"));
    await insertCap(stopped, stop("2019-03-01"));
    await insertCap(later, set("2019-07-01", "month", "999.00"));

    expect(await allocated("2019-06-15")).toBe("683.34");
    // Each cap from its own month: February has the stopped one, not yet stopped.
    expect(await allocated("2019-02-15")).toBe("733.34");
  });

  it("is 0 with no budget in force", async () => {
    expect(await allocated("2019-06-15")).toBe("0");
  });
});

describe("getBudgetTotal() (AC3)", () => {
  beforeEach(clearTotals);
  beforeEach(clearCapsBefore2020);

  async function budgetsOf(...caps: [period: string, amount: string][]) {
    for (const [period, amount] of caps) {
      await insertCap(await createCategory(), set("2019-01-01", period, amount));
    }
  }

  it("gives the total, the month it started, allocated, and what's left", async () => {
    await insertTotal("2018-12-01", "2000.00");
    await insertTotal("2019-01-01", "3000.00");
    await budgetsOf(["month", "600.00"], ["year", "1000.00"]);

    expect(await getBudgetTotal("2019-06")).toEqual({
      total: 3000,
      allocated: 683.34,
      available: 2316.66,
      since: "2019-01-01",
    });
  });

  it("gives 0 left when the budgets use up the total", async () => {
    await insertTotal("2019-01-01", "683.34");
    await budgetsOf(["month", "600.00"], ["year", "1000.00"]);

    expect(await getBudgetTotal("2019-06")).toMatchObject({ total: 683.34, allocated: 683.34, available: 0 });
  });

  it("gives a negative amount left when the budgets add up to more than the total", async () => {
    await insertTotal("2019-01-01", "500.00");
    await budgetsOf(["month", "600.00"], ["year", "1000.00"]);

    expect(await getBudgetTotal("2019-06")).toMatchObject({ total: 500, allocated: 683.34, available: -183.34 });
  });

  it("gives no total before the first change and after a stop, and still counts allocated", async () => {
    await insertTotal("2019-03-01", "3000.00");
    await insertTotal("2019-05-01", null);
    await budgetsOf(["month", "600.00"]);

    const none = { total: null, allocated: 600, available: null, since: null };
    expect(await getBudgetTotal("2019-02")).toEqual(none);
    expect(await getBudgetTotal("2019-04")).toMatchObject({ total: 3000, since: "2019-03-01" });
    expect(await getBudgetTotal("2019-05")).toEqual(none);
  });

  it("carries a total forward to the current month (AC1)", async () => {
    // Read for the month the page reads, with no later total on this database
    // (beforeEach empties the table).
    await insertTotal("2019-01-01", "3000.00");
    const { month } = await getBudgetMonth();

    const today = await getBudgetTotal(month);
    expect(today).toMatchObject({ total: 3000, since: "2019-01-01" });
    expect(today.available).toBeCloseTo(3000 - today.allocated, 2);
  });
});

// Issue #555: spending against the monthly total, across every category. The
// total is database-wide, so these run in 2019, where no other test's
// transactions are left. Each test empties budget_totals first, as the #554
// suites do, and deletes the insertTxn() rows a killed run left before 2020:
// either would throw every later run's sums off.

/** budgetTotalProgressOn() for a date. */
function totalProgressOn(date: string) {
  return budgetTotalProgressOn(sql`${date}`);
}

async function clearLeftovers() {
  await clearTotals();
  await db.execute(sql`DELETE FROM transactions
                       WHERE transaction_description = 'budget progress txn'
                         AND transaction_date < '2020-01-01'`);
}

describe("budgetTotalProgressOn() (AC2)", () => {
  beforeEach(clearLeftovers);

  it("counts every category's Expense minus Refund in the month, later-dated rows included, and nothing else", async () => {
    const account = await createAccount();
    const budgeted = await createCategory("Budget Total Test Budgeted");
    const unbudgeted = await createCategory("Budget Total Test Unbudgeted");
    await insertTotal("2019-03-01", "3000.00");
    await insertCap(budgeted, set("2019-03-01", "month", "600.00"));

    await insertTxn(account, budgeted, "2019-03-01", "-100.00");
    await insertTxn(account, unbudgeted, "2019-03-05", "-200.00");
    // After the date asked about, but in its month.
    await insertTxn(account, unbudgeted, "2019-03-20", "30.00", REFUND_TYPE.id);
    await insertTxn(account, budgeted, "2019-03-31", "-50.00");
    // Outside the month.
    await insertTxn(account, unbudgeted, "2019-02-28", "-1000.00");
    await insertTxn(account, unbudgeted, "2019-04-01", "-1000.00");
    // Other types.
    await insertTxn(account, unbudgeted, "2019-03-12", "-1000.00", WORK_EXPENSE_TYPE.id);
    await insertTxn(account, unbudgeted, "2019-03-13", "1000.00", INCOME_TYPE.id);
    await insertTxn(account, unbudgeted, "2019-03-14", "-1000.00", INTERNAL_TRANSFER_TYPE.id);

    expect(await totalProgressOn("2019-03-10")).toEqual({ total: 3000, actual: 320 });
  });

  it("takes amounts as magnitudes, whichever sign they were stored with", async () => {
    const account = await createAccount();
    const category = await createCategory();
    await insertTotal("2019-03-01", "3000.00");
    await insertTxn(account, category, "2019-03-02", "-40.25");
    await insertTxn(account, category, "2019-03-03", "10.50");
    await insertTxn(account, category, "2019-03-04", "-5.00", REFUND_TYPE.id);
    await insertTxn(account, category, "2019-03-05", "2.25", REFUND_TYPE.id);

    expect(await totalProgressOn("2019-03-15")).toEqual({ total: 3000, actual: 43.5 });
  });

  it("gives the negative net when refunds exceed spending", async () => {
    const account = await createAccount();
    const category = await createCategory();
    await insertTotal("2019-03-01", "3000.00");
    await insertTxn(account, category, "2019-03-02", "-10.00");
    await insertTxn(account, category, "2019-03-03", "25.00", REFUND_TYPE.id);

    expect(await totalProgressOn("2019-03-15")).toEqual({ total: 3000, actual: -15 });
  });

  it("gives 0 for a month with no spending", async () => {
    await insertTotal("2019-03-01", "3000.00");
    expect(await totalProgressOn("2019-03-15")).toEqual({ total: 3000, actual: 0 });
  });

  it("gives null with no total in force: none yet, before the first, or after a stop (AC4)", async () => {
    expect(await totalProgressOn("2019-03-15")).toBeNull();

    await insertTotal("2019-03-01", "3000.00");
    await insertTotal("2019-05-01", null);
    expect(await totalProgressOn("2019-02-28")).toBeNull();
    expect(await totalProgressOn("2019-04-30")).toEqual({ total: 3000, actual: 0 });
    expect(await totalProgressOn("2019-05-01")).toBeNull();
  });

  it("judges the month's spending, not the spending since the total started (AC5)", async () => {
    // The total starts two months before the month read, with spending in its
    // own month: a window opened at starts_on would count that too.
    const account = await createAccount();
    const category = await createCategory();
    await insertTotal("2019-01-01", "3000.00");
    await insertTxn(account, category, "2019-01-15", "-500.00");
    await insertTxn(account, category, "2019-02-15", "-250.00");
    await insertTxn(account, category, "2019-03-10", "-80.00");

    expect(await totalProgressOn("2019-03-15")).toEqual({ total: 3000, actual: 80 });
  });
});

describe("getBudgetTotalProgress() (AC5)", () => {
  beforeEach(clearLeftovers);

  it("reads the month it's given, the same as any day in it", async () => {
    const account = await createAccount();
    const category = await createCategory();
    await insertTotal("2019-03-01", "3000.00");
    await insertTxn(account, category, "2019-03-31", "-40.00");
    await insertTxn(account, category, "2019-04-01", "-99.00");

    const given = await getBudgetTotalProgress("2019-03");
    expect(given).toEqual({ total: 3000, actual: 40 });
    expect(given).toEqual(await totalProgressOn("2019-03-31"));
  });

  it("keeps an earlier month's total and spending when the total is edited and stopped later", async () => {
    const account = await createAccount();
    const category = await createCategory();
    await insertTotal("2019-01-01", "3000.00");
    await insertTxn(account, category, "2019-03-10", "-120.00");
    await insertTxn(account, category, "2019-04-10", "-999.00");
    const before = await getBudgetTotalProgress("2019-03");

    await insertTotal("2019-04-01", "3500.00");
    await insertTotal("2019-06-01", null);

    expect(before).toEqual({ total: 3000, actual: 120 });
    expect(await getBudgetTotalProgress("2019-03")).toEqual(before);
    expect(await getBudgetTotalProgress("2019-04")).toEqual({ total: 3500, actual: 999 });
    expect(await getBudgetTotalProgress("2019-06")).toBeNull();
    // A month before the first total has none.
    expect(await getBudgetTotalProgress("2018-12")).toBeNull();
  });
});

describe("lockBudgets()", () => {
  /** The SQLSTATE of a driver error, directly or under drizzle's wrapper. */
  function sqlState(error: unknown): unknown {
    const e = error as { code?: unknown; cause?: { code?: unknown } };
    return e.code ?? e.cause?.code;
  }

  it("gives up after its lock timeout while another session holds the lock", async () => {
    const release = gate();
    const locked = gate();
    const holder = db.transaction(async (tx) => {
      await lockBudgets(tx);
      locked.open();
      await release.wait;
    });
    await locked.wait;

    let error: unknown;
    try {
      await db.transaction((tx) => lockBudgets(tx, { lockTimeout: "100ms" }));
    } catch (e) {
      error = e;
    } finally {
      release.open();
      await holder;
    }

    // 55P03, lock_not_available: the action reports it as a failure.
    expect(sqlState(error)).toBe("55P03");
  });

  it("restores the transaction's lock_timeout once the lock is granted", async () => {
    const after = await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT set_config('lock_timeout', '7s', true)`);
      await lockBudgets(tx, { lockTimeout: "1s" });
      const result = await tx.execute<{ lock_timeout: string }>(sql`SELECT current_setting('lock_timeout') AS lock_timeout`);
      return result.rows[0].lock_timeout;
    });

    expect(after).toBe("7s");
  });
});
