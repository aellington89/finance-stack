import { describe, it, expect, vi } from "vitest";
import {
  BUDGET_GAUGE_MAX,
  BUDGET_GAUGE_SEGMENTS,
  PERIOD_LABELS,
  budgetHistoryBounds,
  budgetHref,
  budgetStatus,
  monthHasTurned,
  readBudgetFigures,
  sortByUrgency,
} from "@/components/accounting/budget-view";
import { RANGE_COLORS } from "@/components/charts/range-colors";

// Issue #542. The instant the database's month ends, as getBudgetMonth() gives it.
const ENDS_AT = Date.UTC(2026, 11, 1);

describe("monthHasTurned", () => {
  it("is false before the month ends", () => {
    expect(monthHasTurned(ENDS_AT, ENDS_AT - 1)).toBe(false);
  });

  it("is true from the instant it ends", () => {
    expect(monthHasTurned(ENDS_AT, ENDS_AT)).toBe(true);
    expect(monthHasTurned(ENDS_AT, ENDS_AT + 86_400_000)).toBe(true);
  });
});

describe("PERIOD_LABELS", () => {
  it("names each period as the tab shows it", () => {
    expect(PERIOD_LABELS).toEqual({ month: "Monthly", year: "Yearly" });
  });
});

// Issue #543: a budget's figures against its cap.
describe("budgetStatus", () => {
  it("is under at 80% and below, labelled with the whole percent", () => {
    expect(budgetStatus(80, 100)).toEqual({
      percent: 80,
      percentLabel: "80%",
      remaining: 20,
      overBy: 0,
      state: "under",
    });
  });

  it("is near above 80% and up to the cap (AC4)", () => {
    expect(budgetStatus(80.01, 100).state).toBe("near");
    expect(budgetStatus(80.5, 100)).toMatchObject({ percent: 80.5, percentLabel: "80%", state: "near" });
  });

  it("reads 100% only exactly at the cap, which isn't over (AC4)", () => {
    expect(budgetStatus(100, 100)).toEqual({
      percent: 100,
      percentLabel: "100%",
      remaining: 0,
      overBy: 0,
      state: "near",
    });
    expect(budgetStatus(99.95, 100).percentLabel).toBe("99%");
    expect(budgetStatus(599.7, 600).percentLabel).toBe("99%");
  });

  it("rounds up once over the cap, so the label never reads 100% beside an overage (AC4)", () => {
    expect(budgetStatus(100.01, 100)).toMatchObject({ percentLabel: "101%", state: "over" });
    expect(budgetStatus(600.5, 600)).toMatchObject({
      percentLabel: "101%",
      remaining: 0,
      overBy: 0.5,
      state: "over",
    });
  });

  it("works in whole cents, so no float error reaches a figure", () => {
    // actualCents / capCents * 100 would give 28.999999999999996, and "28%".
    expect(budgetStatus(29, 100)).toMatchObject({ percent: 29, percentLabel: "29%" });
    expect(budgetStatus(472.1, 600)).toMatchObject({ remaining: 127.9, overBy: 0 });
    expect(budgetStatus(672.4, 600)).toMatchObject({ remaining: 0, overBy: 72.4 });
  });

  it("gives the real percent past the gauge's end (AC5)", () => {
    expect(budgetStatus(212, 100)).toMatchObject({ percent: 212, percentLabel: "212%", state: "over" });
  });

  it("reads 0% when refunds exceed spending, with the whole cap and more left (AC6)", () => {
    expect(budgetStatus(-20, 600)).toEqual({
      percent: 0,
      percentLabel: "0%",
      remaining: 620,
      overBy: 0,
      state: "under",
    });
  });
});

describe("sortByUrgency", () => {
  const row = (category: string, actual: number, cap: number) => ({ category, actual, cap });

  it("lists the highest percent used first, so every budget over its cap comes first (AC3)", () => {
    const rows = [
      row("Groceries", 300, 600),
      row("Dining", 130, 100),
      row("Travel", -20, 600),
      row("Fuel", 95, 100),
      row("Gifts", 2120, 1000),
    ];
    expect(sortByUrgency(rows).map((r) => r.category)).toEqual([
      "Gifts",
      "Dining",
      "Fuel",
      "Groceries",
      "Travel",
    ]);
  });

  it("breaks ties by category name, negative nets included at 0%", () => {
    const rows = [row("Zoo", 50, 100), row("Apples", 500, 1000), row("Mail", -5, 10), row("Books", 0, 10)];
    expect(sortByUrgency(rows).map((r) => r.category)).toEqual(["Apples", "Zoo", "Books", "Mail"]);
  });

  it("returns a new array and leaves its input alone", () => {
    const rows = [row("B", 10, 100), row("A", 90, 100)];
    const sorted = sortByUrgency(rows);
    expect(sorted).not.toBe(rows);
    expect(rows.map((r) => r.category)).toEqual(["B", "A"]);
  });
});

describe("BUDGET_GAUGE_SEGMENTS", () => {
  // Issue #543: green to 80 %, yellow to the cap, red past it to the scale's end.
  // GaugeBadge's bounds are inclusive, so these match budgetStatus()'s states.
  it("runs green, yellow, red at 80, 100 and the end of the scale", () => {
    expect(BUDGET_GAUGE_MAX).toBe(150);
    expect(BUDGET_GAUGE_SEGMENTS).toEqual([
      { max: 80, color: RANGE_COLORS.green },
      { max: 100, color: RANGE_COLORS.yellow },
      { max: BUDGET_GAUGE_MAX, color: RANGE_COLORS.red },
    ]);
  });
});

// Issue #560: each of the tab's controls keeps the others' parameters.
describe("budgetHref (#560 AC7)", () => {
  const PATH = "/dashboard/accounting/budget";
  const href = (qs: string, changes: Record<string, string | null>) =>
    budgetHref(new URLSearchParams(qs), changes);

  it("sets a parameter and keeps the others", () => {
    expect(href("dateFrom=2026-03-01&category=12", { month: "2026-10" })).toBe(
      `${PATH}?dateFrom=2026-03-01&category=12&month=2026-10`
    );
  });

  it("replaces one already there, however many times it's given", () => {
    expect(href("month=2026-10&category=12&month=x", { month: "2026-09" })).toBe(
      `${PATH}?month=2026-09&category=12`
    );
  });

  it("deletes one, however many times it's given, and keeps the others", () => {
    expect(href("month=2026-10&category=12&month=x", { month: null })).toBe(`${PATH}?category=12`);
  });

  it("gives the bare path when none are left", () => {
    expect(href("month=2026-10", { month: null })).toBe(PATH);
    expect(href("", { month: null })).toBe(PATH);
  });

  it("leaves the parameters it's given as they were", () => {
    const params = new URLSearchParams("month=2026-10&category=12");
    budgetHref(params, { month: null, category: "7" });
    expect(params.toString()).toBe("month=2026-10&category=12");
  });
});

// Issues #544 and #555: the page's one choice of reads for the month it shows.
describe("readBudgetFigures", () => {
  const reads = () => ({
    current: vi.fn(async (month: string) => `current:${month}`),
    through: vi.fn(async (month: string) => `through:${month}`),
    total: vi.fn(async (month: string) => `total:${month}`),
  });

  it("reads the current month's budgets as #543 does, and its total (#555 AC5)", async () => {
    const r = reads();
    expect(await readBudgetFigures({ ok: true, month: null }, "2026-12", r)).toEqual({
      rows: "current:2026-12",
      total: "total:2026-12",
    });
    expect(r.through).not.toHaveBeenCalled();
  });

  it("reads an earlier month's budgets as they stood at its end, and that month's total (#555 AC5)", async () => {
    const r = reads();
    expect(await readBudgetFigures({ ok: true, month: "2026-09" }, "2026-12", r)).toEqual({
      rows: "through:2026-09",
      total: "total:2026-09",
    });
    expect(r.current).not.toHaveBeenCalled();
  });

  it("reads nothing for a month that can't be shown", async () => {
    const r = reads();
    expect(
      await readBudgetFigures({ ok: false, error: "Choose a month." }, "2026-12", r)
    ).toBeNull();
    expect(r.current).not.toHaveBeenCalled();
    expect(r.through).not.toHaveBeenCalled();
    expect(r.total).not.toHaveBeenCalled();
  });
});

// Issues #555, #560: which history sets the paging floor, and which the chart's first month and
// Current budgets' empty state.
describe("budgetHistoryBounds", () => {
  it("pages back to a total set before any category budget, with no category history or chart (#555 AC7, #560 AC14)", () => {
    expect(budgetHistoryBounds({ any: "2026-02", categories: null })).toEqual({
      earliest: "2026-02",
      earliestCap: null,
      hasHistory: false,
    });
  });

  it("pages back to the earlier of the two, and starts the chart at the first budget (#555 AC7, #560 AC5)", () => {
    expect(budgetHistoryBounds({ any: "2026-02", categories: "2026-05" })).toEqual({
      earliest: "2026-02",
      earliestCap: "2026-05",
      hasHistory: true,
    });
  });

  it("has no floor and no history before anything is set", () => {
    expect(budgetHistoryBounds({ any: null, categories: null })).toEqual({
      earliest: null,
      earliestCap: null,
      hasHistory: false,
    });
  });
});
