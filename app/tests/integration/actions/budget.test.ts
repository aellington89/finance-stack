import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { and, asc, eq, gt, inArray, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { auditLog, budgetCaps, transactionCategories } from "@/drizzle/schema";
import { createBudget, stopBudget, updateBudget } from "@/lib/actions/budget";
import { capsInForceOn, getBudgets } from "@/lib/queries/budgets";
import type { ActionState } from "@/lib/actions/utils";
import { maxAuditId } from "../audit-watermark";

/**
 * The budget actions (Issue #542, part 2; ADR 0008). Every change starts this
 * month, so like the recurring actions these can't inject "today": the month
 * is read from the database's CURRENT_DATE before each test. A cap for last
 * month is inserted directly, since the app never writes one.
 *
 * Each test makes its own categories; deleting them cascades to their caps.
 */

const emptyState: ActionState = { success: false, errors: {}, message: "" };

function makeFormData(fields: Record<string, string | undefined>): FormData {
  const fd = new FormData();
  for (const [key, val] of Object.entries(fields)) if (val !== undefined) fd.append(key, val);
  return fd;
}

/** This month as `YYYY-MM`, its first day, and last month's first and last days. */
let month: { loaded: string; first: string; lastFirst: string; lastEnd: string };

beforeEach(async () => {
  const result = await db.execute<{ loaded: string; first: string; last_first: string; last_end: string }>(sql`
    SELECT to_char(CURRENT_DATE, 'YYYY-MM') AS loaded,
           date_trunc('month', CURRENT_DATE::timestamp)::date::text AS first,
           (date_trunc('month', CURRENT_DATE::timestamp) - interval '1 month')::date::text AS last_first,
           (date_trunc('month', CURRENT_DATE::timestamp)::date - 1)::text AS last_end
  `);
  const row = result.rows[0];
  month = { loaded: row.loaded, first: row.first, lastFirst: row.last_first, lastEnd: row.last_end };
});

const createdCategoryIds: number[] = [];

afterEach(async () => {
  if (createdCategoryIds.length === 0) return;
  await db
    .delete(transactionCategories)
    .where(inArray(transactionCategories.transactionCategoryId, createdCategoryIds));
  createdCategoryIds.length = 0;
});

async function createCategory(name = "Budget Actions Test"): Promise<number> {
  const [row] = await db
    .insert(transactionCategories)
    .values({ transactionCategory: name })
    .returning({ id: transactionCategories.transactionCategoryId });
  createdCategoryIds.push(row.id);
  return row.id;
}

/** Last month's cap, as an earlier save would have left it. */
async function insertLastMonth(categoryId: number, period: string, amount: string) {
  await db.insert(budgetCaps).values({ transactionCategoryId: categoryId, startsOn: month.lastFirst, period, amount });
}

const form = (categoryId: number, overrides: Record<string, string | undefined> = {}) =>
  makeFormData({
    transactionCategoryId: String(categoryId),
    period: "month",
    amount: "600",
    loadedMonth: month.loaded,
    ...overrides,
  });

const stopForm = (categoryId: number, overrides: Record<string, string | undefined> = {}) =>
  makeFormData({ transactionCategoryId: String(categoryId), loadedMonth: month.loaded, ...overrides });

type Row = { startsOn: string; period: string | null; amount: string | null };

/** Every budget_caps row for a category, oldest first. */
async function rowsFor(categoryId: number): Promise<Row[]> {
  return db
    .select({ startsOn: budgetCaps.startsOn, period: budgetCaps.period, amount: budgetCaps.amount })
    .from(budgetCaps)
    .where(eq(budgetCaps.transactionCategoryId, categoryId))
    .orderBy(asc(budgetCaps.startsOn));
}

/** The cap capsInForceOn() gives a category on a date, or undefined. */
async function capOn(date: string, categoryId: number) {
  const result = await db.execute<{ starts_on: string; period: string | null; amount: string | null }>(sql`
    SELECT c.starts_on::text AS starts_on, c.period, c.amount::text AS amount
    FROM ${capsInForceOn(sql`${date}`)} c
    WHERE c.transaction_category_id = ${categoryId}
  `);
  return result.rows[0];
}

async function budgetAuditRowsSince(watermark: number) {
  return db
    .select({ id: auditLog.auditId })
    .from(auditLog)
    .where(and(gt(auditLog.auditId, watermark), eq(auditLog.tableName, "budget_caps")));
}

describe("createBudget()", () => {
  it("saves a monthly budget from this month", async () => {
    const category = await createCategory();

    const result = await createBudget(emptyState, form(category));

    expect(result).toEqual({ success: true, errors: {}, message: "Budget saved" });
    expect(await rowsFor(category)).toEqual([{ startsOn: month.first, period: "month", amount: "600.00" }]);
  });

  it("lists the saved budget on the Budget tab's read, since this month (AC1)", async () => {
    const category = await createCategory("Budget Actions Test AC1");

    await createBudget(emptyState, form(category, { period: "year", amount: "7200.5" }));

    // What the page renders after the save's revalidation, or a reload.
    const listed = (await getBudgets(month.loaded)).filter((b) => b.transactionCategoryId === category);
    expect(listed).toEqual([
      {
        transactionCategoryId: category,
        category: "Budget Actions Test AC1",
        period: "year",
        amount: 7200.5,
        monthlyShare: 600.05,
        since: month.first,
      },
    ]);
  });

  it("saves a yearly budget", async () => {
    const category = await createCategory();

    expect(await createBudget(emptyState, form(category, { period: "year", amount: "7200.50" }))).toMatchObject({
      success: true,
    });
    expect(await rowsFor(category)).toEqual([{ startsOn: month.first, period: "year", amount: "7200.50" }]);
  });

  it("refuses a second budget for a category with one in force (AC5)", async () => {
    const category = await createCategory();
    await createBudget(emptyState, form(category));

    const result = await createBudget(emptyState, form(category, { amount: "700" }));

    expect(result).toEqual({ success: false, errors: {}, message: "This category already has a budget." });
    expect(await rowsFor(category)).toEqual([{ startsOn: month.first, period: "month", amount: "600.00" }]);
  });

  it("refuses one of two concurrent creates, leaving one row (AC5)", async () => {
    const category = await createCategory();

    const results = await Promise.all([
      createBudget(emptyState, form(category, { amount: "600" })),
      createBudget(emptyState, form(category, { amount: "700" })),
    ]);

    expect(results.filter((r) => r.success)).toHaveLength(1);
    expect(results.filter((r) => !r.success)).toEqual([
      { success: false, errors: {}, message: "This category already has a budget." },
    ]);
    expect(await rowsFor(category)).toHaveLength(1);
  });

  it("refuses a zero amount with a field message, writing nothing (AC6)", async () => {
    const category = await createCategory();

    const result = await createBudget(emptyState, form(category, { amount: "0" }));

    expect(result).toEqual({
      success: false,
      errors: { amount: ["Enter a positive dollar amount (e.g. 600 or 99.50)"] },
      message: "Validation failed",
    });
    expect(await rowsFor(category)).toEqual([]);
  });

  it("refuses a category that doesn't exist, on the category field", async () => {
    const category = await createCategory();
    await db.delete(transactionCategories).where(eq(transactionCategories.transactionCategoryId, category));

    const result = await createBudget(emptyState, form(category));

    expect(result).toEqual({
      success: false,
      errors: { transactionCategoryId: ["Category not found"] },
      message: "Category not found",
    });
  });

  it("puts a malformed loaded month's text in the message, since its field is hidden", async () => {
    const category = await createCategory();

    const result = await createBudget(emptyState, form(category, { loadedMonth: "2026-13" }));

    expect(result).toEqual({
      success: false,
      errors: { loadedMonth: ["Reload the page and try again"] },
      message: "Reload the page and try again",
    });
    expect(await rowsFor(category)).toEqual([]);
  });

  it("replaces this month's stop when a budget is added again (AC4)", async () => {
    const category = await createCategory();
    await insertLastMonth(category, "month", "600.00");
    await stopBudget(emptyState, stopForm(category));

    expect(await createBudget(emptyState, form(category, { amount: "500" }))).toMatchObject({ success: true });

    expect(await rowsFor(category)).toEqual([
      { startsOn: month.lastFirst, period: "month", amount: "600.00" },
      { startsOn: month.first, period: "month", amount: "500.00" },
    ]);
  });

  it("re-adding last month's cap after a stop leaves no change this month", async () => {
    const category = await createCategory();
    await insertLastMonth(category, "month", "600.00");
    await stopBudget(emptyState, stopForm(category));

    expect(await createBudget(emptyState, form(category, { amount: "600.00" }))).toMatchObject({ success: true });

    expect(await rowsFor(category)).toEqual([{ startsOn: month.lastFirst, period: "month", amount: "600.00" }]);
  });
});

describe("updateBudget()", () => {
  it("changes the period and amount from this month, leaving last month's cap (AC2)", async () => {
    const category = await createCategory();
    await insertLastMonth(category, "month", "600.00");

    const result = await updateBudget(emptyState, form(category, { period: "year", amount: "7200" }));

    expect(result).toEqual({ success: true, errors: {}, message: "Budget updated" });
    expect(await capOn(month.first, category)).toEqual({ starts_on: month.first, period: "year", amount: "7200.00" });
    expect(await capOn(month.lastEnd, category)).toEqual({
      starts_on: month.lastFirst,
      period: "month",
      amount: "600.00",
    });
  });

  it("keeps two edits in one month as one row, the second (AC3)", async () => {
    const category = await createCategory();
    await insertLastMonth(category, "month", "600.00");

    await updateBudget(emptyState, form(category, { amount: "650" }));
    await updateBudget(emptyState, form(category, { amount: "700" }));

    expect(await rowsFor(category)).toEqual([
      { startsOn: month.lastFirst, period: "month", amount: "600.00" },
      { startsOn: month.first, period: "month", amount: "700.00" },
    ]);
  });

  it("leaves no change this month when edited back to last month's cap (AC3)", async () => {
    const category = await createCategory();
    await insertLastMonth(category, "month", "600.00");
    await updateBudget(emptyState, form(category, { amount: "650" }));

    expect(await updateBudget(emptyState, form(category, { amount: "600" }))).toMatchObject({ success: true });

    expect(await rowsFor(category)).toEqual([{ startsOn: month.lastFirst, period: "month", amount: "600.00" }]);
  });

  it("writes no row and no audit row for an edit that changes nothing (AC12)", async () => {
    const category = await createCategory();
    await createBudget(emptyState, form(category, { amount: "600.00" }));
    const before = await rowsFor(category);
    const watermark = await maxAuditId();

    const result = await updateBudget(emptyState, form(category, { amount: "600" }));

    expect(result).toEqual({ success: true, errors: {}, message: "Budget updated" });
    expect(await rowsFor(category)).toEqual(before);
    expect(await budgetAuditRowsSince(watermark)).toEqual([]);
  });

  it("refuses a category with no budget in force", async () => {
    const category = await createCategory();

    expect(await updateBudget(emptyState, form(category))).toEqual({
      success: false,
      errors: {},
      message: "Budget not found",
    });
    expect(await rowsFor(category)).toEqual([]);
  });

  it("changes only the category it names", async () => {
    const category = await createCategory("Budget Actions Test A");
    const other = await createCategory("Budget Actions Test B");
    await insertLastMonth(category, "month", "600.00");
    await insertLastMonth(other, "month", "300.00");

    await updateBudget(emptyState, form(category, { amount: "650" }));

    expect(await rowsFor(other)).toEqual([{ startsOn: month.lastFirst, period: "month", amount: "300.00" }]);
  });
});

describe("stopBudget()", () => {
  it("stops a budget from this month, leaving last month's cap (AC4)", async () => {
    const category = await createCategory();
    await insertLastMonth(category, "month", "600.00");

    const result = await stopBudget(emptyState, stopForm(category));

    expect(result).toEqual({ success: true, errors: {}, message: "Budget stopped" });
    expect(await capOn(month.first, category)).toEqual({ starts_on: month.first, period: null, amount: null });
    expect(await capOn(month.lastEnd, category)).toMatchObject({ period: "month", amount: "600.00" });
  });

  it("leaves no rows when the budget was added this month (AC4)", async () => {
    const category = await createCategory();
    await createBudget(emptyState, form(category));

    expect(await stopBudget(emptyState, stopForm(category))).toMatchObject({ success: true });

    expect(await rowsFor(category)).toEqual([]);
  });

  it("refuses a category with no budget in force, a stopped one included", async () => {
    const category = await createCategory();
    await insertLastMonth(category, "month", "600.00");
    await stopBudget(emptyState, stopForm(category));

    expect(await stopBudget(emptyState, stopForm(category))).toEqual({
      success: false,
      errors: {},
      message: "Budget not found",
    });
  });
});

describe("a month that has ended (AC11)", () => {
  const STALE = { success: false, errors: {}, message: "The month has changed. Reload to see this month's budgets." };

  it("refuses each action posted for last month, writing nothing", async () => {
    const category = await createCategory();
    await insertLastMonth(category, "month", "600.00");
    const stale = month.lastFirst.slice(0, 7);
    const watermark = await maxAuditId();

    expect(await createBudget(emptyState, form(category, { loadedMonth: stale }))).toEqual(STALE);
    expect(await updateBudget(emptyState, form(category, { amount: "700", loadedMonth: stale }))).toEqual(STALE);
    expect(await stopBudget(emptyState, stopForm(category, { loadedMonth: stale }))).toEqual(STALE);

    expect(await rowsFor(category)).toEqual([{ startsOn: month.lastFirst, period: "month", amount: "600.00" }]);
    expect(await budgetAuditRowsSince(watermark)).toEqual([]);
  });
});
