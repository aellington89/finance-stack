import { describe, it, expect, vi } from "vitest";
import {
  budgetChartMonths,
  chartSummary,
  describeBars,
  describeMonth,
  periodSwitches,
  readBudgetChart,
  spanLabel,
  spanPhrase,
  type BudgetChartMonth,
} from "@/components/accounting/budget-chart-view";
import type { BudgetMonthFigures } from "@/lib/queries/budgets";
import type { BudgetPeriod } from "@/lib/validations/budget";
import { shiftMonth } from "@/lib/validations/budget-month";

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

/**
 * One month per letter from `from` on: "m" monthly, "y" yearly, "-" no budget,
 * and a capital for a month over its cap, by a cent: the least that counts.
 */
const months = (pattern: string, from = "2026-01"): BudgetChartMonth[] =>
  [...pattern].map((c, i) => {
    const month = shiftMonth(from, i);
    if (c === "-") return gap(month);
    const period: BudgetPeriod = c.toLowerCase() === "m" ? "month" : "year";
    const overBy = c === c.toUpperCase() ? 0.01 : 0;
    return { month, period, spent: 600 + overBy, cap: 600, overBy };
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

describe("chartSummary (#560 AC11)", () => {
  // Every case asserts the whole line, which starts with the category and the span.
  it.each([
    ["none over", "mmmmmmmmmmmm", "January–December 2026: over its cap in 0 of 12 months with a monthly budget."],
    ["some over", "mMmmMmmmmmmM", "January–December 2026: over its cap in 3 of 12 months with a monthly budget."],
    ["gaps, which don't count", "--Mm-m", "January–June 2026: over its cap in 1 of 3 months with a monthly budget."],
    ["a lone month over", "M", "January 2026: over its cap in its one month with a monthly budget."],
    ["a lone month not over", "-m-", "January–March 2026: not over its cap in its one month with a monthly budget."],
  ])("counts a monthly budget's months over: %s", (_, pattern, expected) => {
    expect(chartSummary("Dining", months(pattern))).toBe(`Dining, ${expected}`);
  });

  it.each([
    ["passed mid-year", "yyyyyyyyYYYY", "2026-01", "January–December 2026: passed its yearly cap in September 2026."],
    ["passed in January", "YYY", "2026-01", "January–March 2026: passed its yearly cap in January 2026."],
    ["already over in the first month shown", "YYY", "2026-10", "October–December 2026: already over its yearly cap in October 2026."],
    ["already over in its first month, after a gap", "---YY", "2026-01", "January–May 2026: already over its yearly cap in April 2026."],
    ["already over when it starts again", "yy---Y", "2026-01", "January–June 2026: already over its yearly cap in June 2026."],
    ["passed after it starts again", "yy--yY", "2026-01", "January–June 2026: passed its yearly cap in June 2026."],
    ["never over", "yyy", "2026-01", "January–March 2026: never over its yearly cap."],
    ["over again after a dip", "yYyY", "2026-01", "January–April 2026: passed its yearly cap in February 2026."],
  ])("says when a yearly budget passed its cap: %s", (_, pattern, from, expected) => {
    expect(chartSummary("Travel", months(pattern, from))).toBe(`Travel, ${expected}`);
  });

  it.each([
    [
      "both of two",
      "YYyyyyyyyyYY",
      "2025-11",
      "November 2025–October 2026: already over its yearly cap in November 2025 and passed it in September 2026.",
    ],
    [
      "only the first",
      "yyyyyYYYYyyy",
      "2026-04",
      "April 2026–March 2027: passed its yearly cap in September 2026.",
    ],
    [
      "only the second",
      "yyyyY",
      "2025-11",
      "November 2025–March 2026: passed its yearly cap in March 2026.",
    ],
    ["neither", "yyyy", "2025-11", "November 2025–February 2026: never over its yearly cap."],
    [
      "a second already over",
      "yY--YY",
      "2025-11",
      "November 2025–April 2026: passed its yearly cap in December 2025 and already over it in March 2026.",
    ],
    [
      "all of three",
      `yyyy${"Y".repeat(8)}${"y".repeat(7)}${"Y".repeat(5)}${"y".repeat(8)}${"Y".repeat(4)}`,
      "2024-01",
      "January 2024–December 2026: passed its yearly cap in May 2024, passed it in August 2025, and passed it in September 2026.",
    ],
  ])("names only the years that went over: %s", (_, pattern, from, expected) => {
    expect(chartSummary("Travel", months(pattern, from))).toBe(`Travel, ${expected}`);
  });

  it.each([
    [
      "monthly first",
      "mmMmmyyyYYYY",
      "January–December 2026: over its cap in 1 of 5 months with a monthly budget; passed its yearly cap in September 2026.",
    ],
    [
      "yearly first",
      "yYmM",
      "January–April 2026: over its cap in 1 of 2 months with a monthly budget; passed its yearly cap in February 2026.",
    ],
    [
      "yearly from a month it's already over in",
      "mmmmmYY",
      "January–July 2026: over its cap in 0 of 5 months with a monthly budget; already over its yearly cap in June 2026.",
    ],
    [
      "yearly again, from a month it's already over in",
      "yymmmY",
      "January–June 2026: over its cap in 0 of 3 months with a monthly budget; already over its yearly cap in June 2026.",
    ],
  ])("gives a budget that switched both parts, the monthly one first: %s", (_, pattern, expected) => {
    expect(chartSummary("Dining", months(pattern))).toBe(`Dining, ${expected}`);
  });
});

describe("readBudgetChart (#560)", () => {
  const GROCERIES = 3;
  const HOBBIES = 20;
  /** The form options: every category, Hobbies too, which never has a row here. */
  const categories = [
    { id: DINING, name: "Dining" },
    { id: GROCERIES, name: "Groceries" },
    { id: HOBBIES, name: "Hobbies" },
    { id: TRAVEL, name: "Travel" },
  ];
  const bounds = { current: "2026-12", earliest: "2025-02" as string | null, categories };
  const travel = (month: string, over: Partial<BudgetMonthFigures> = {}) =>
    row(month, { transactionCategoryId: TRAVEL, category: "Travel", ...over });
  const groceries = (month: string, over: Partial<BudgetMonthFigures> = {}) =>
    row(month, { transactionCategoryId: GROCERIES, category: "Groceries", ...over });

  const reading = (rows: BudgetMonthFigures[]) => vi.fn(async () => rows);
  const chart = (
    rows: BudgetMonthFigures[],
    params: Parameters<typeof readBudgetChart>[0] = {},
  ) => readBudgetChart(params, bounds, reading(rows));

  describe("with nothing to show (AC8, AC14)", () => {
    it("is hidden with no category budget ever set, whatever the dates", async () => {
      const read = reading([]);
      const none = { ...bounds, earliest: null };
      expect(await readBudgetChart({}, none, read)).toEqual({ kind: "hidden" });
      expect(await readBudgetChart({ dateFrom: "nope" }, none, read)).toEqual({ kind: "hidden" });
      expect(read).not.toHaveBeenCalled();
    });

    const RANGE = "Choose dates from February 2025 to December 2026.";
    it.each([
      ["a bad date", "2026-02-30", undefined, "Date must be a valid date in YYYY-MM-DD format"],
      ["a start after its end", "2026-06-10", "2026-06-01", "Start date must be on or before the end date"],
      ["a range in the future", "2027-01-01", "2027-02-01", RANGE],
      ["a range before the earliest change", "2024-01-01", "2025-01-31", RANGE],
    ])("gives the error for %s, and reads nothing", async (_, dateFrom, dateTo, message) => {
      const read = reading([row("2026-12")]);
      expect(await readBudgetChart({ dateFrom, dateTo }, bounds, read)).toEqual({
        kind: "error",
        message,
      });
      expect(read).not.toHaveBeenCalled();
    });

    it("names the one month it can show when there's only one", async () => {
      const first = { ...bounds, earliest: "2026-12" };
      expect(await readBudgetChart({ dateTo: "2026-11-30" }, first, reading([]))).toEqual({
        kind: "error",
        message: "Choose dates in December 2026.",
      });
    });

    it.each([
      ["no category", undefined],
      ["a category", String(DINING)],
      ["one that isn't an id", "1.5"],
    ])("says no budget was in force in the span, with %s in the address", async (_, category) => {
      const params = { dateFrom: "2026-04-10", dateTo: "2026-05-10", category };
      expect(await chart([], params)).toEqual({ kind: "none", from: "2026-04", to: "2026-05" });
    });
  });

  it.each([
    ["the last 12 months with no range", {}, "2026-01", "2026-12"],
    ["a range's whole months", { dateFrom: "2025-11-20", dateTo: "2026-03-02" }, "2025-11", "2026-03"],
  ])("reads %s, once", async (_, params, from, to) => {
    const read = reading([row(from)]);
    expect(await readBudgetChart(params, bounds, read)).toMatchObject({ kind: "figures", from, to });
    expect(read.mock.calls).toEqual([[from, to]]);
  });

  it("lists every category with a budget in any month of the span, once, by name (AC1)", async () => {
    const rows = [travel("2026-01"), groceries("2026-11"), row("2026-11"), row("2026-12")];
    expect(await chart(rows)).toMatchObject({
      options: [
        { id: DINING, name: "Dining" },
        { id: GROCERIES, name: "Groceries" },
        { id: TRAVEL, name: "Travel" },
      ],
    });
  });

  describe("with no category chosen (AC1)", () => {
    it.each([
      [
        "the most of its cap used, not the most spent",
        [row("2026-12", { actual: 300 }), travel("2026-12", { cap: 5000, actual: 900 })],
        DINING,
      ],
      [
        "the first by name in a tie",
        [travel("2026-12", { actual: 300 }), row("2026-12", { actual: 300 })],
        DINING,
      ],
      [
        "the most used in the latest month, not in an earlier one",
        [row("2026-11", { actual: 900 }), row("2026-12"), travel("2026-12", { actual: 10 })],
        TRAVEL,
      ],
      [
        "the most used in the latest month with a budget, when the last has none",
        [row("2026-08", { actual: 900 }), row("2026-09"), travel("2026-09", { actual: 10 })],
        TRAVEL,
      ],
    ])("starts on %s", async (_, rows, selected) => {
      expect(await chart(rows)).toMatchObject({ kind: "figures", selected });
    });
  });

  describe("with a category in the address (AC9)", () => {
    const span = { dateFrom: "2026-10-01", dateTo: "2026-12-31" };
    // Dining is the default: it's the only one with spending in November, the
    // latest month with a budget.
    const rows = [
      row("2026-10"),
      travel("2026-10", { actual: 672.4 }),
      row("2026-11", { actual: 10 }),
      travel("2026-11"),
    ];
    const options = [
      { id: DINING, name: "Dining" },
      { id: TRAVEL, name: "Travel" },
    ];

    it.each([
      ["a listed one", String(TRAVEL)],
      ["the first of several", [String(TRAVEL), String(DINING)]],
    ])("charts %s through the span's end, gaps included", async (_, category) => {
      expect(await chart(rows, { ...span, category })).toEqual({
        kind: "figures",
        from: "2026-10",
        to: "2026-12",
        options,
        selected: TRAVEL,
        months: [
          { month: "2026-10", period: "month", spent: 672.4, cap: 600, overBy: 72.4 },
          { month: "2026-11", period: "month", spent: 0, cap: 600, overBy: 0 },
          gap("2026-12"),
        ],
      });
    });

    it("charts one stopped before the latest month with a budget, from the span's first month", async () => {
      const stopped = [travel("2026-11", { actual: 672.4 }), row("2026-12")];
      expect(await chart(stopped, { ...span, category: String(TRAVEL) })).toMatchObject({
        kind: "figures",
        selected: TRAVEL,
        months: [
          gap("2026-10"),
          { month: "2026-11", period: "month", spent: 672.4, cap: 600, overBy: 72.4 },
          gap("2026-12"),
        ],
      });
    });

    it.each([
      ["an empty one", ""],
      ["an empty first one", ["", String(TRAVEL)]],
    ])("reads %s as none chosen", async (_, category) => {
      expect(await chart(rows, { ...span, category })).toMatchObject({
        kind: "figures",
        selected: DINING,
      });
    });

    it.each([
      ["one with no budget in the span, by name", String(HOBBIES), "Hobbies"],
      ["a deleted one, with no name", "999", null],
      ["a number that isn't an id", "1.5", null],
      ["text", "dining", null],
    ])("never charts another category for %s", async (_, category, name) => {
      expect(await chart(rows, { ...span, category })).toEqual({
        kind: "unlisted",
        from: "2026-10",
        to: "2026-12",
        options,
        name,
      });
    });
  });

  it("doesn't change with the month the gauges show (AC13)", async () => {
    const rows = [row("2026-09", { actual: 900 }), row("2026-12"), travel("2026-12", { actual: 10 })];
    const state = await chart(rows);
    expect(state).toMatchObject({ kind: "figures", selected: TRAVEL });
    expect(await chart(rows, { month: "2026-09" })).toEqual(state);
    expect(await chart(rows, { month: "nope" })).toEqual(state);
  });
});
