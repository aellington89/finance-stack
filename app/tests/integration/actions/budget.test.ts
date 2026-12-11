import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { revalidatePath } from "next/cache";
import { and, asc, eq, gt, inArray, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { auditLog, budgetCaps, budgetTotals, transactionCategories } from "@/drizzle/schema";
import {
  createBudget,
  createBudgetTotal,
  stopBudget,
  stopBudgetTotal,
  updateBudget,
  updateBudgetTotal,
} from "@/lib/actions/budget";
import { allocatedOn, capsInForceOn, getBudgets, getBudgetTotal, lockBudgets } from "@/lib/queries/budgets";
import type { ActionState } from "@/lib/actions/utils";
import type { Tx } from "@/lib/db/audited";
import { formatCurrency } from "@/lib/format/financial";
import { maxAuditId } from "../audit-watermark";
import { gate, waitForBlockedSessions } from "../blocked-sessions";

/**
 * The budget actions (Issue #542, part 2; ADR 0008). Every change starts this
 * month, so like the recurring actions these can't inject "today": the month
 * is read from the database's CURRENT_DATE before each test. A cap for last
 * month is inserted directly, since the app never writes one.
 *
 * Each test makes its own categories; deleting them cascades to their caps.
 *
 * The monthly total (Issue #554) is one for the whole app, so every total is
 * deleted before each test (a dev server may have left one in force, and the
 * table isn't seeded), and a test that sets one sets it relative to what's
 * already allocated (`above()`). Its rows from last month on are deleted after
 * each test too.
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
  await db.delete(budgetTotals);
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

// ── The monthly total (Issue #554, part 2; ADR 0009) ──

/** What's allocated before the test, in cents: every total is set against it. */
let baseCents: number;

beforeEach(async () => {
  const result = await db.execute<{ allocated: string }>(
    sql`SELECT ${allocatedOn(sql`CURRENT_DATE`)}::text AS allocated`
  );
  baseCents = Math.round(Number(result.rows[0].allocated) * 100);
});

afterEach(async () => {
  await db.execute(sql`DELETE FROM budget_totals WHERE starts_on >= ${month.lastFirst}::date`);
});

/** What was allocated before the test plus `dollars`, as a form posts it. */
const above = (dollars: number) => ((baseCents + Math.round(dollars * 100)) / 100).toFixed(2);

/** The same figure as a message prints it. */
const aboveText = (dollars: number) => formatCurrency(Number(above(dollars)));

/** A total row, as an earlier save (or a rollback) would have left it. */
async function insertTotal(startsOn: string, amount: string | null) {
  await db.insert(budgetTotals).values({ startsOn, amount });
}

/** Sets this month's total so that `room` is available against what's allocated now. */
async function setTotalWithRoom(room: number) {
  await db.execute(sql`
    INSERT INTO budget_totals (starts_on, amount)
    VALUES (${month.first}::date, ${allocatedOn(sql`CURRENT_DATE`)} + ${room.toFixed(2)}::numeric)
  `);
}

/** The total's rows from last month on, oldest first. */
async function totalRows() {
  return db
    .select({ startsOn: budgetTotals.startsOn, amount: budgetTotals.amount })
    .from(budgetTotals)
    .where(sql`${budgetTotals.startsOn} >= ${month.lastFirst}::date`)
    .orderBy(asc(budgetTotals.startsOn));
}

async function totalAuditRowsSince(watermark: number) {
  return db
    .select({ id: auditLog.auditId })
    .from(auditLog)
    .where(and(gt(auditLog.auditId, watermark), eq(auditLog.tableName, "budget_totals")));
}

const totalForm = (amount: string, overrides: Record<string, string | undefined> = {}) =>
  makeFormData({ amount, loadedMonth: month.loaded, ...overrides });

const totalStopForm = (overrides: Record<string, string | undefined> = {}) =>
  makeFormData({ loadedMonth: month.loaded, ...overrides });

const OVER = "This budget would go over the monthly total.";
const NO_ROOM = "This budget would go over the monthly total, and nothing is left in it for this budget.";

/** "… Up to $X a month is available for it", and ", $Y a year" for a yearly save. */
const roomMessage = (monthly: string, yearly?: string) =>
  `${OVER} Up to ${monthly} a month is available for it${yearly === undefined ? "" : `, ${yearly} a year`}.`;

/** A refusal the dialog shows under the amount, and as a toast. */
const refusedOnAmount = (text: string): ActionState => ({ success: false, errors: { amount: [text] }, message: text });

const belowAllocated = (allocated: string) =>
  refusedOnAmount(`The total can't be less than the ${allocated} allocated to category budgets.`);

describe("createBudgetTotal()", () => {
  it("sets the total from this month (AC2)", async () => {
    const result = await createBudgetTotal(emptyState, totalForm(above(3000)));

    expect(result).toEqual({ success: true, errors: {}, message: "Monthly total saved" });
    expect(await totalRows()).toEqual([{ startsOn: month.first, amount: above(3000) }]);
  });

  it("refuses a second total while one is in force, refreshing the page that offered it", async () => {
    await insertTotal(month.lastFirst, above(3000));
    vi.mocked(revalidatePath).mockClear();

    expect(await createBudgetTotal(emptyState, totalForm(above(2500)))).toEqual({
      success: false,
      errors: {},
      message: "A monthly total is already set.",
    });
    expect(await totalRows()).toEqual([{ startsOn: month.lastFirst, amount: above(3000) }]);
    // A refusal means the page was out of date: its card offered Set total.
    expect(revalidatePath).toHaveBeenCalledWith("/dashboard/accounting/budget");
  });

  it("replaces this month's stop when a total is set again", async () => {
    await insertTotal(month.lastFirst, above(3000));
    await insertTotal(month.first, null);

    expect(await createBudgetTotal(emptyState, totalForm(above(2500)))).toMatchObject({ success: true });

    expect(await totalRows()).toEqual([
      { startsOn: month.lastFirst, amount: above(3000) },
      { startsOn: month.first, amount: above(2500) },
    ]);
  });

  it("refuses a total below what's allocated, writing nothing, and accepts one equal to it (AC6)", async () => {
    const category = await createCategory();
    await createBudget(emptyState, form(category, { amount: "600" }));
    const watermark = await maxAuditId();

    expect(await createBudgetTotal(emptyState, totalForm(above(599.99)))).toEqual(belowAllocated(aboveText(600)));
    expect(await totalRows()).toEqual([]);
    expect(await totalAuditRowsSince(watermark)).toEqual([]);

    expect(await createBudgetTotal(emptyState, totalForm(above(600)))).toMatchObject({ success: true });
  });

  it("refuses a zero amount with a field message, writing nothing", async () => {
    expect(await createBudgetTotal(emptyState, totalForm("0"))).toEqual({
      success: false,
      errors: { amount: ["Enter a positive dollar amount (e.g. 600 or 99.50)"] },
      message: "Validation failed",
    });
    expect(await totalRows()).toEqual([]);
  });
});

describe("updateBudgetTotal()", () => {
  it("changes the total from this month, leaving last month's (AC2)", async () => {
    await insertTotal(month.lastFirst, above(3000));

    const result = await updateBudgetTotal(emptyState, totalForm(above(3500)));

    expect(result).toEqual({ success: true, errors: {}, message: "Monthly total updated" });
    expect(await totalRows()).toEqual([
      { startsOn: month.lastFirst, amount: above(3000) },
      { startsOn: month.first, amount: above(3500) },
    ]);
  });

  it("keeps two edits in one month as one row, the second", async () => {
    await insertTotal(month.lastFirst, above(3000));

    await updateBudgetTotal(emptyState, totalForm(above(3500)));
    await updateBudgetTotal(emptyState, totalForm(above(4000)));

    expect(await totalRows()).toEqual([
      { startsOn: month.lastFirst, amount: above(3000) },
      { startsOn: month.first, amount: above(4000) },
    ]);
  });

  it("leaves no change this month when edited back to last month's total", async () => {
    await insertTotal(month.lastFirst, above(3000));
    await updateBudgetTotal(emptyState, totalForm(above(3500)));

    expect(await updateBudgetTotal(emptyState, totalForm(above(3000)))).toMatchObject({ success: true });

    expect(await totalRows()).toEqual([{ startsOn: month.lastFirst, amount: above(3000) }]);
  });

  it("writes no row and no audit row for an edit that changes nothing (AC9)", async () => {
    // A fixed amount, not above(): the no-op returns before the total is
    // compared with what's allocated, so it needn't cover it.
    await insertTotal(month.first, "3000.00");
    const watermark = await maxAuditId();

    // 3000 posted against a stored 3000.00: equal as numeric, so no write.
    const result = await updateBudgetTotal(emptyState, totalForm("3000"));

    expect(result).toEqual({ success: true, errors: {}, message: "Monthly total updated" });
    expect(await totalRows()).toEqual([{ startsOn: month.first, amount: "3000.00" }]);
    expect(await totalAuditRowsSince(watermark)).toEqual([]);
  });

  it("refuses with no total in force, a stopped one included", async () => {
    const NOT_FOUND = { success: false, errors: {}, message: "Monthly total not found" };
    expect(await updateBudgetTotal(emptyState, totalForm(above(3000)))).toEqual(NOT_FOUND);

    await insertTotal(month.lastFirst, above(3000));
    await insertTotal(month.first, null);
    expect(await updateBudgetTotal(emptyState, totalForm(above(3500)))).toEqual(NOT_FOUND);
  });

  it("refuses lowering the total below what's allocated, and accepts it at allocated (AC6)", async () => {
    const category = await createCategory();
    await createBudget(emptyState, form(category, { amount: "600" }));
    await insertTotal(month.first, above(3000));

    expect(await updateBudgetTotal(emptyState, totalForm(above(599.99)))).toEqual(belowAllocated(aboveText(600)));
    expect(await totalRows()).toEqual([{ startsOn: month.first, amount: above(3000) }]);

    expect(await updateBudgetTotal(emptyState, totalForm(above(600)))).toMatchObject({ success: true });
    expect(await totalRows()).toEqual([{ startsOn: month.first, amount: above(600) }]);
  });

  it("over-allocated after a rollback, accepts raising the total and refuses lowering it (AC6)", async () => {
    const category = await createCategory();
    await createBudget(emptyState, form(category, { amount: "600" }));
    // What a version without the checks could have left.
    await insertTotal(month.first, above(300));

    expect(await updateBudgetTotal(emptyState, totalForm(above(400)))).toMatchObject({ success: true });
    expect(await updateBudgetTotal(emptyState, totalForm(above(350)))).toEqual(belowAllocated(aboveText(600)));
    expect(await totalRows()).toEqual([{ startsOn: month.first, amount: above(400) }]);
  });
});

describe("stopBudgetTotal()", () => {
  it("stops the total from this month, leaving last month's (AC2)", async () => {
    await insertTotal(month.lastFirst, above(3000));

    const result = await stopBudgetTotal(emptyState, totalStopForm());

    expect(result).toEqual({ success: true, errors: {}, message: "Monthly total stopped" });
    expect(await totalRows()).toEqual([
      { startsOn: month.lastFirst, amount: above(3000) },
      { startsOn: month.first, amount: null },
    ]);
  });

  it("leaves no rows when the total was set this month", async () => {
    await createBudgetTotal(emptyState, totalForm(above(3000)));

    expect(await stopBudgetTotal(emptyState, totalStopForm())).toMatchObject({ success: true });

    expect(await totalRows()).toEqual([]);
  });

  it("is never refused for what's allocated, even when over", async () => {
    const category = await createCategory();
    await createBudget(emptyState, form(category, { amount: "600" }));
    await insertTotal(month.first, above(300));

    expect(await stopBudgetTotal(emptyState, totalStopForm())).toMatchObject({ success: true });
  });

  it("refuses with no total in force", async () => {
    expect(await stopBudgetTotal(emptyState, totalStopForm())).toEqual({
      success: false,
      errors: {},
      message: "Monthly total not found",
    });
  });
});

describe("the monthly total in a month that has ended", () => {
  it("refuses each total action posted for last month, writing nothing", async () => {
    const STALE = { success: false, errors: {}, message: "The month has changed. Reload to see this month's budgets." };
    await insertTotal(month.lastFirst, above(3000));
    const stale = month.lastFirst.slice(0, 7);
    const watermark = await maxAuditId();

    expect(await createBudgetTotal(emptyState, totalForm(above(3000), { loadedMonth: stale }))).toEqual(STALE);
    expect(await updateBudgetTotal(emptyState, totalForm(above(3500), { loadedMonth: stale }))).toEqual(STALE);
    expect(await stopBudgetTotal(emptyState, totalStopForm({ loadedMonth: stale }))).toEqual(STALE);

    expect(await totalRows()).toEqual([{ startsOn: month.lastFirst, amount: above(3000) }]);
    expect(await totalAuditRowsSince(watermark)).toEqual([]);
  });
});

describe("category budgets inside the monthly total (AC4, AC5, AC7)", () => {
  it("refuses a monthly budget over what's available, writing nothing (AC4)", async () => {
    await setTotalWithRoom(1000);
    const category = await createCategory();
    const watermark = await maxAuditId();

    const result = await createBudget(emptyState, form(category, { amount: "1000.01" }));

    expect(result).toEqual(refusedOnAmount(roomMessage("$1,000.00")));
    expect(await rowsFor(category)).toEqual([]);
    expect(await budgetAuditRowsSince(watermark)).toEqual([]);
  });

  it("refuses a yearly budget over what's available, with the yearly figure too (AC4)", async () => {
    await setTotalWithRoom(1000);
    const category = await createCategory();

    // $12,000.01 a year is $1,000.01 a month, rounded up to the cent.
    const result = await createBudget(emptyState, form(category, { period: "year", amount: "12000.01" }));

    expect(result).toEqual(refusedOnAmount(roomMessage("$1,000.00", "$12,000.00")));
    expect(await rowsFor(category)).toEqual([]);
  });

  it("accepts budgets that use up exactly what's available, monthly and yearly (AC5)", async () => {
    await setTotalWithRoom(1000);
    const monthly = await createCategory("Budget Fit Monthly");
    const yearly = await createCategory("Budget Fit Yearly");

    expect(await createBudget(emptyState, form(monthly, { amount: "400" }))).toMatchObject({ success: true });
    expect(await createBudget(emptyState, form(yearly, { period: "year", amount: "7200" }))).toMatchObject({
      success: true,
    });

    expect((await getBudgetTotal(month.loaded)).available).toBe(0);
  });

  it("counts an edit's own share as available to it (AC4, AC5)", async () => {
    await setTotalWithRoom(1000);
    const category = await createCategory();
    await createBudget(emptyState, form(category, { amount: "600" }));

    expect(await updateBudget(emptyState, form(category, { amount: "1000.01" }))).toEqual(
      refusedOnAmount(roomMessage("$1,000.00"))
    );
    expect(await updateBudget(emptyState, form(category, { amount: "1000" }))).toMatchObject({ success: true });
  });

  it("gives the yearly figure for the period being saved: monthly to yearly, not yearly to monthly (AC4)", async () => {
    await setTotalWithRoom(1000);
    const monthly = await createCategory("Budget Fit Monthly");
    const yearly = await createCategory("Budget Fit Yearly");
    await createBudget(emptyState, form(monthly, { amount: "600" }));
    await createBudget(emptyState, form(yearly, { period: "year", amount: "1200" }));
    // Allocated is up 700 of the 1000: each edit gets the 300 left plus its own share.

    expect(await updateBudget(emptyState, form(monthly, { period: "year", amount: "12000" }))).toEqual(
      refusedOnAmount(roomMessage("$900.00", "$10,800.00"))
    );
    expect(await updateBudget(emptyState, form(yearly, { period: "month", amount: "1000" }))).toEqual(
      refusedOnAmount(roomMessage("$400.00"))
    );
  });

  it("refuses an edit back to last month's cap that would go over, keeping this month's (AC4)", async () => {
    const category = await createCategory();
    await insertLastMonth(category, "month", "900.00");
    await updateBudget(emptyState, form(category, { amount: "500" }));
    await setTotalWithRoom(100);

    expect(await updateBudget(emptyState, form(category, { amount: "900" }))).toEqual(
      refusedOnAmount(roomMessage("$600.00"))
    );
    expect(await rowsFor(category)).toEqual([
      { startsOn: month.lastFirst, period: "month", amount: "900.00" },
      { startsOn: month.first, period: "month", amount: "500.00" },
    ]);
  });

  it("gives no figure when the total is fully allocated, monthly or yearly (AC4)", async () => {
    const held = await createCategory("Budget Fit Held");
    await createBudget(emptyState, form(held, { amount: "500" }));
    await setTotalWithRoom(0);
    const category = await createCategory();

    expect(await createBudget(emptyState, form(category, { amount: "0.01" }))).toEqual(refusedOnAmount(NO_ROOM));
    expect(await createBudget(emptyState, form(category, { period: "year", amount: "0.01" }))).toEqual(
      refusedOnAmount(NO_ROOM)
    );
  });

  it("over-allocated after a rollback, gives no figure, and still saves a budget lowered or stopped", async () => {
    const held = await createCategory("Budget Fit Held");
    await createBudget(emptyState, form(held, { amount: "500" }));
    // A version without the checks let allocated go 250 over.
    await setTotalWithRoom(-250);
    const category = await createCategory();

    expect(await createBudget(emptyState, form(category, { amount: "10" }))).toEqual(refusedOnAmount(NO_ROOM));
    expect(await createBudget(emptyState, form(category, { period: "year", amount: "120" }))).toEqual(
      refusedOnAmount(NO_ROOM)
    );
    expect(await updateBudget(emptyState, form(held, { amount: "400" }))).toMatchObject({ success: true });
    expect(await stopBudget(emptyState, stopForm(held))).toMatchObject({ success: true });
  });

  it("over-allocated after a rollback, offers an edit its own share when that's more than the room left (AC4)", async () => {
    const held = await createCategory("Budget Fit Held");
    await createBudget(emptyState, form(held, { amount: "600" }));
    // 250 over: the total less allocated plus its share is only 350, but the
    // no-worse rule saves anything up to the 600 it holds.
    await setTotalWithRoom(-250);

    expect(await updateBudget(emptyState, form(held, { amount: "700" }))).toEqual(
      refusedOnAmount(roomMessage("$600.00"))
    );
    expect(await updateBudget(emptyState, form(held, { period: "year", amount: "7200.01" }))).toEqual(
      refusedOnAmount(roomMessage("$600.00", "$7,200.00"))
    );
    expect(await updateBudget(emptyState, form(held, { period: "year", amount: "7200" }))).toMatchObject({
      success: true,
    });
  });

  it("saves as before once the total is stopped (AC7)", async () => {
    await setTotalWithRoom(100);
    expect(await stopBudgetTotal(emptyState, totalStopForm())).toMatchObject({ success: true });
    const category = await createCategory();

    expect(await createBudget(emptyState, form(category, { amount: "5000" }))).toMatchObject({ success: true });
  });
});

describe("two saves at once (AC8)", () => {
  /**
   * Holds the budget lock in a session of its own, after `work`, until the
   * returned release is called. The action under test then has to wait.
   */
  async function holdBudgetLock(work: (tx: Tx) => Promise<void>) {
    const release = gate();
    const locked = gate();
    const session = db.transaction(async (tx) => {
      try {
        await lockBudgets(tx);
        await work(tx);
      } finally {
        locked.open();
      }
      await release.wait;
    });
    // Seen by the release below; this only keeps a failed `work` from also
    // being reported as an unhandled rejection before then.
    session.catch(() => {});
    await locked.wait;
    return async () => {
      release.open();
      await session;
    };
  }

  /** Starts `action`, proves it waits on the lock, then lets the session commit. */
  async function raceAgainst<T>(release: () => Promise<void>, action: () => Promise<T>): Promise<T> {
    const pending = action();
    try {
      await waitForBlockedSessions(1);
    } finally {
      // Released even when the wait fails, or cleanup would block on the lock.
      await release();
    }
    return pending;
  }

  it("refuses a budget when another save uses up what's available while it waits", async () => {
    await setTotalWithRoom(1000);
    const first = await createCategory("Budget Race First");
    const second = await createCategory("Budget Race Second");

    const release = await holdBudgetLock(async (tx) => {
      await tx.insert(budgetCaps).values({ transactionCategoryId: first, startsOn: month.first, period: "month", amount: "1000.00" });
    });
    const result = await raceAgainst(release, () => createBudget(emptyState, form(second, { amount: "1" })));

    expect(result).toEqual(refusedOnAmount(NO_ROOM));
    expect(await rowsFor(second)).toEqual([]);
  });

  it("refuses a budget when the total is lowered while it waits", async () => {
    await setTotalWithRoom(1000);
    const category = await createCategory();

    const release = await holdBudgetLock(async (tx) => {
      await tx.execute(sql`UPDATE budget_totals SET amount = amount - 999 WHERE starts_on = ${month.first}::date`);
    });
    const result = await raceAgainst(release, () => createBudget(emptyState, form(category, { amount: "2" })));

    expect(result).toEqual(refusedOnAmount(roomMessage("$1.00")));
    expect(await rowsFor(category)).toEqual([]);
  });

  it("refuses lowering the total when a budget is added while it waits", async () => {
    await insertTotal(month.first, above(1000));
    const category = await createCategory();

    const release = await holdBudgetLock(async (tx) => {
      await tx.insert(budgetCaps).values({ transactionCategoryId: category, startsOn: month.first, period: "month", amount: "600.00" });
    });
    const result = await raceAgainst(release, () => updateBudgetTotal(emptyState, totalForm(above(500))));

    expect(result).toEqual(belowAllocated(aboveText(600)));
    expect(await totalRows()).toEqual([{ startsOn: month.first, amount: above(1000) }]);
  });
});
