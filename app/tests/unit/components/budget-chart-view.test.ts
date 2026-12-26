import { describe, it, expect } from "vitest";
import {
  budgetChartMonths,
  describeBars,
  describeMonth,
  periodSwitches,
  spanLabel,
  spanPhrase,
  type BudgetChartMonth,
} from "@/components/accounting/budget-chart-view";
import type { BudgetMonthFigures } from "@/lib/queries/budgets";
import type { BudgetPeriod } from "@/lib/validations/budget";

// Issue #560: the Budget tab's month-by-month chart, before anything is drawn.

const DINING = 12;
const TRAVEL = 15;

/** A row as getBudgetMonths() gives it: Dining's, monthly, on a $600.00 cap. */
const row = (month: string, over: Partial<BudgetMonthFigures> = {}): BudgetMonthFigures => ({
  month,
  transactionCategoryId: DINING,
  category: "Dining",
  period: "month",
  cap: 600,
  actual: 0,
  ...over,
});

const gap = (month: string): BudgetChartMonth => ({
  month,
  period: null,
  spent: null,
  cap: null,
  overBy: null,
});

/** One month of a budget with these figures, through budgetChartMonths(). */
const monthOf = (actual: number, cap: number) =>
  budgetChartMonths([row("2026-12", { actual, cap })], DINING, "2026-12", "2026-12")[0];

/** Months from January 2026 on: "m" monthly, "y" yearly, "-" no budget. */
const months = (pattern: string): BudgetChartMonth[] =>
  [...pattern].map((c, i) => {
    const month = `2026-${String(i + 1).padStart(2, "0")}`;
    if (c === "-") return gap(month);
    const period: BudgetPeriod = c === "m" ? "month" : "year";
    return { month, period, spent: 0, cap: 600, overBy: 0 };
  });

describe("budgetChartMonths (#560 AC2, AC3, AC4)", () => {
  it("gives each month its own figures, both ends included, across a year's turn", () => {
    const rows = [
      row("2025-11", { actual: 472.1 }),
      row("2025-12", { actual: 672.4 }),
      row("2026-01", { period: "year", cap: 5000, actual: 300 }),
    ];
    expect(budgetChartMonths(rows, DINING, "2025-11", "2026-01")).toEqual([
      { month: "2025-11", period: "month", spent: 472.1, cap: 600, overBy: 0 },
      { month: "2025-12", period: "month", spent: 672.4, cap: 600, overBy: 72.4 },
      { month: "2026-01", period: "year", spent: 300, cap: 5000, overBy: 0 },
    ]);
  });

  it("fills a gap before, between and after the budget's months", () => {
    const rows = [row("2026-02"), row("2026-04")];
    expect(budgetChartMonths(rows, DINING, "2026-01", "2026-05")).toEqual([
      gap("2026-01"),
      expect.objectContaining({ month: "2026-02", period: "month" }),
      gap("2026-03"),
      expect.objectContaining({ month: "2026-04", period: "month" }),
      gap("2026-05"),
    ]);
  });

  it("reads only the category's own rows", () => {
    const travel = { transactionCategoryId: TRAVEL, category: "Travel", actual: 999 };
    const rows = [
      row("2026-01", { actual: 50 }),
      row("2026-01", travel),
      row("2026-02", travel),
    ];
    expect(budgetChartMonths(rows, DINING, "2026-01", "2026-02")).toEqual([
      { month: "2026-01", period: "month", spent: 50, cap: 600, overBy: 0 },
      gap("2026-02"),
    ]);
  });

  it("gives only gaps to a category with no rows", () => {
    expect(budgetChartMonths([row("2026-01")], TRAVEL, "2026-01", "2026-02")).toEqual([
      gap("2026-01"),
      gap("2026-02"),
    ]);
  });

  it("is over only strictly past the cap, and keeps a month of refunds negative", () => {
    expect(monthOf(600, 600)).toMatchObject({ spent: 600, overBy: 0 });
    expect(monthOf(600.01, 600)).toMatchObject({ spent: 600.01, overBy: 0.01 });
    expect(monthOf(-20, 600)).toMatchObject({ spent: -20, overBy: 0 });
  });
});

describe("periodSwitches (#560 AC10)", () => {
  it.each([
    ["one period throughout", "mmm"],
    ["a gap within one period", "y-y"],
    ["a first budget after a gap", "--yy"],
    ["no budget at all", "---"],
  ])("finds none in %s", (_, pattern) => {
    expect(periodSwitches(months(pattern))).toEqual([]);
  });

  it.each([
    ["monthly to yearly", "mmyy", [{ month: "2026-03", period: "year" }]],
    ["yearly to monthly", "yym", [{ month: "2026-03", period: "month" }]],
    ["one across a gap, at the new period's first month", "m--y", [{ month: "2026-04", period: "year" }]],
    [
      "two in a row",
      "mym",
      [
        { month: "2026-02", period: "year" },
        { month: "2026-03", period: "month" },
      ],
    ],
  ])("finds %s", (_, pattern, expected) => {
    expect(periodSwitches(months(pattern))).toEqual(expected);
  });
});

describe("describeMonth (#560 AC3, AC4)", () => {
  it.each([
    ["under its cap", 472.1, "$472.10 of $600.00", null],
    ["exactly at its cap", 600, "$600.00 of $600.00", null],
    ["a cent over it", 600.01, "$600.01 of $600.00", "Over by $0.01"],
    ["well over it", 1672.4, "$1,672.40 of $600.00", "Over by $1,072.40"],
    ["below zero, after refunds", -20, "-$20.00 of $600.00", null],
  ])("words a month %s", (_, actual, figures, over) => {
    expect(describeMonth(monthOf(actual, 600))).toEqual({ figures, over });
  });

  it("says a gap had no budget", () => {
    expect(describeMonth(gap("2026-12"))).toEqual({ figures: "No budget", over: null });
  });
});

describe("describeBars (#560)", () => {
  const MONTHLY = "Monthly budget: each bar is the month's spending.";
  const YEARLY = "Yearly budget: each bar is the year's spending through that month.";

  it.each([
    ["a monthly budget", "-mm", MONTHLY],
    ["a yearly budget", "y-y", YEARLY],
    ["both, monthly first whichever the chart starts with", "yy-m", `${MONTHLY} ${YEARLY}`],
    ["no budget at all, with nothing", "---", ""],
  ])("says what a bar means for %s", (_, pattern, expected) => {
    expect(describeBars(months(pattern))).toBe(expected);
  });
});

describe("spanLabel and spanPhrase (#560 AC9)", () => {
  it.each([
    ["one month", "2026-12", "2026-12", "December 2026", "in December 2026"],
    ["one year", "2026-01", "2026-03", "January–March 2026", "from January to March 2026"],
    [
      "two years",
      "2025-11",
      "2026-10",
      "November 2025–October 2026",
      "from November 2025 to October 2026",
    ],
    [
      "one month to the same one a year later",
      "2025-12",
      "2026-12",
      "December 2025–December 2026",
      "from December 2025 to December 2026",
    ],
  ])("names %s", (_, from, to, label, phrase) => {
    expect(spanLabel(from, to)).toBe(label);
    expect(spanPhrase(from, to)).toBe(phrase);
  });
});
