import type { ReactElement, ReactNode } from "react";
import { afterEach, describe, it, expect, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { TimeSeriesChart } from "@/components/charts/net-worth-chart";
import { NetWorthTimeSeriesChart } from "@/components/charts/net-worth-timeseries-chart";
import { WaterfallChart } from "@/components/charts/waterfall-chart";
import { DebtWaterfallChart } from "@/components/charts/debt-waterfall-chart";
import { AssetsTimeSeriesChart } from "@/components/charts/assets-timeseries-chart";
import { LiabilitiesTimeSeriesChart } from "@/components/charts/liabilities-timeseries-chart";
import { AccountingChart } from "@/components/charts/accounting-chart";
import { WorkExpensesChart } from "@/components/charts/work-expenses-chart";
import { BudgetHistoryChart } from "@/components/charts/budget-history-chart";
import type { BudgetChartMonth } from "@/components/accounting/budget-chart-view";
import { formatCurrencyCompact } from "@/lib/format/financial";
import { shiftMonth } from "@/lib/validations/budget-month";
import { ExpensesCategoryChart } from "@/components/charts/expenses-category-chart";
import { AssetAllocationChart } from "@/components/charts/asset-allocation-chart";
import { LiabilityAllocationChart } from "@/components/charts/liability-allocation-chart";
import type { TimeSeriesPoint } from "@/lib/queries/dashboard";
import type {
  DecompositionPoint,
  WaterfallData,
} from "@/lib/queries/net-worth-drilldown";
import type {
  AllocationData,
  AssetDecompositionPoint,
} from "@/lib/queries/assets-drilldown";
import type {
  DebtWaterfallData,
  LiabilityAllocationData,
  LiabilityDecompositionPoint,
} from "@/lib/queries/liabilities-drilldown";
import type {
  AccountingTimeSeriesPoint,
  CategoryBreakdown,
} from "@/lib/queries/accounting";
import type { WorkExpenseTimeSeriesPoint } from "@/lib/queries/work-expenses";

// Issue #144. The one place the recharts wrappers are rendered, because the
// contract under test exists only in a drawn chart: the accessible name is the
// text recharts writes into its <svg>'s <title>, and a prop is no guarantee of
// that. Treemap is the case in point. Its types reject `title` and `desc`, and
// forced past the compiler they still never reach the SVG, which is why the
// two allocation charts name a wrapper instead.
//
// The budget chart (Issue #560) is also checked for what it draws, at the end.
//
// jsdom has no layout, so the real ResponsiveContainer measures 0×0 and
// recharts draws nothing (docs/testing.md). A fixed size is all this needs.
// The files stay out of the coverage denominator all the same. Drawing a chart
// runs its axis formatters, but the other eleven are asserted by name only, so
// counting them would be coverage with no assertion behind it. The budget
// chart's logic is in budget-chart-view.ts and budget-cap-line.ts, which count.
vi.mock("recharts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("recharts")>();
  const { cloneElement } = await import("react");
  return {
    ...actual,
    ResponsiveContainer: ({ children }: { children: ReactNode }) =>
      cloneElement(children as ReactElement<{ width?: number; height?: number }>, {
        width: 800,
        height: 400,
      }),
  };
});

const points: TimeSeriesPoint[] = [
  { date: "2026-09-01", totalAssets: 10_000, totalLiabilities: -2_000, netWorth: 8_000 },
  { date: "2026-09-02", totalAssets: 10_500, totalLiabilities: -2_000, netWorth: 8_500 },
];

const account = {
  categoryId: 1,
  categoryName: "Current Asset",
  accountTypeId: 2,
  accountTypeName: "Checking",
  accountId: 7,
  accountName: "Everyday",
};
const decomposition: DecompositionPoint[] = [
  { ...account, date: "2026-09-01", cumulativeBalance: 8_000 },
  { ...account, date: "2026-09-02", cumulativeBalance: 8_500 },
];
const assetDecomposition: AssetDecompositionPoint[] = decomposition.map((p) => ({
  ...p,
  liquidityClass: "liquid",
}));
const liabilityDecomposition: LiabilityDecompositionPoint[] = [
  { ...account, categoryId: 5, categoryName: "Current Liability", date: "2026-09-01", cumulativeBalance: -2_000 },
  { ...account, categoryId: 5, categoryName: "Current Liability", date: "2026-09-02", cumulativeBalance: -1_900 },
];

const waterfall: WaterfallData = {
  startNetWorth: 8_000,
  endNetWorth: 8_500,
  categories: [
    { categoryId: 1, categoryName: "Current Asset", startBalance: 8_000, endBalance: 8_500, change: 500 },
  ],
};
const debtWaterfall: DebtWaterfallData = {
  startBalance: -2_000,
  endBalance: -1_900,
  payments: 150,
  interestAccrued: -50,
  other: 0,
};

const accounting: AccountingTimeSeriesPoint[] = [
  { date: "2026-09-01", totalIncome: 5_000, totalExpenses: 3_000, totalInvestments: 500 },
  { date: "2026-10-01", totalIncome: 5_200, totalExpenses: 2_800, totalInvestments: 600 },
];
const workExpenses: WorkExpenseTimeSeriesPoint[] = [
  { date: "2026-09-01", totalExpenses: 200, totalReimbursements: 150 },
];
const categories: CategoryBreakdown[] = [
  { category: "Housing", total: 1_500 },
  { category: "Food", total: 600 },
];

const assetAllocation: AllocationData = {
  totalAssets: 10_000,
  asOf: "2026-09-02",
  byCategory: [
    {
      categoryId: 1,
      categoryName: "Current Asset",
      value: 10_000,
      percentOfTotal: 100,
      children: [
        { accountTypeId: 2, accountTypeName: "Checking", value: 10_000, percentOfParent: 100, percentOfTotal: 100 },
      ],
    },
  ],
};
const liabilityAllocation: LiabilityAllocationData = {
  totalLiabilities: -2_000,
  currentLiabilities: -2_000,
  nonCurrentLiabilities: 0,
  asOf: "2026-09-02",
  byCategory: [
    {
      categoryId: 5,
      categoryName: "Current Liability",
      value: -2_000,
      percentOfTotal: 100,
      children: [
        { accountTypeId: 15, accountTypeName: "Credit Card", value: -2_000, percentOfParent: 100, percentOfTotal: 100 },
      ],
    },
  ],
};

// The SVG's own <desc>: recharts renders <title> and <desc> as its first two
// children, so the first <desc> under the chart is the one.
const descOf = (svg: Element) => svg.querySelector("desc")?.textContent;

// The card title the chart sits under. The SVG's <title> carries the same
// text, so an unscoped getByText would find both.
const cardTitle = (name: string) =>
  screen.getByText(name, { selector: "[data-slot='card-title']" });

describe("chart accessible names", () => {
  // recharts' accessibility layer makes each of these a focusable
  // role="application"; before #144 every one of them was an unnamed tab stop.
  it.each([
    {
      name: "Net Worth Over Time",
      chart: <NetWorthTimeSeriesChart timeSeries={points} decomposition={decomposition} />,
      desc: "Line chart of net worth across the selected date range.",
    },
    {
      name: "Net Worth Waterfall",
      chart: <WaterfallChart data={waterfall} />,
      desc: "Bar chart bridging net worth from the start to the end of the selected range, with one bar for each account category that changed.",
    },
    {
      name: "Debt Waterfall",
      chart: <DebtWaterfallChart data={debtWaterfall} />,
      desc: "Bar chart bridging total liabilities from the start to the end of the selected range through payments, interest and other changes.",
    },
    {
      name: "Assets Over Time (by category)",
      chart: <AssetsTimeSeriesChart decomposition={assetDecomposition} />,
      desc: "Stacked area chart of asset balances across the selected date range, one band per account category.",
    },
    {
      name: "Liabilities Over Time (by category)",
      chart: <LiabilitiesTimeSeriesChart decomposition={liabilityDecomposition} />,
      desc: "Stacked area chart of liability balances across the selected date range, one band per account category.",
    },
    {
      name: "Totals Over Time",
      chart: <AccountingChart data={accounting} />,
      desc: "Area chart of total income, expenses and investments, one point per month.",
    },
    {
      name: "Expenses vs Reimbursements Over Time",
      chart: <WorkExpensesChart data={workExpenses} />,
      desc: "Bar chart of work expenses and reimbursements, one pair of bars per month.",
    },
    {
      name: "Total Expenses by Category",
      chart: <ExpensesCategoryChart data={categories} />,
      desc: "Donut chart of totals by category, showing the ten largest and grouping any others as Other.",
    },
  ])("names $name after its card title and says what it plots", ({ name, chart, desc }) => {
    render(chart);

    const svg = screen.getByRole("application", { name });
    expect(descOf(svg)).toBe(desc);
    expect(cardTitle(name)).toBeInTheDocument();
  });

  it("names the category donut after whatever title the page gives it", () => {
    render(<ExpensesCategoryChart data={categories} title="Work Expenses by Category" />);

    expect(
      screen.getByRole("application", { name: "Work Expenses by Category" })
    ).toBeInTheDocument();
  });

  it("describes the accounting chart in the grouping the filter chose", () => {
    render(<AccountingChart data={accounting} timeGrouping="day_of_week" />);

    const svg = screen.getByRole("application", { name: "Totals Over Time" });
    expect(descOf(svg)).toBe(
      "Area chart of total income, expenses and investments, one point per day of week."
    );
  });

  it("re-describes the net worth chart when its mode splits the line", async () => {
    const user = userEvent.setup();
    render(<NetWorthTimeSeriesChart timeSeries={points} decomposition={decomposition} />);

    await user.click(screen.getByRole("button", { name: "By Account Type" }));

    const svg = screen.getByRole("application", { name: "Net Worth Over Time" });
    expect(descOf(svg)).toBe(
      "Line chart of net worth split into one line per account type, across the selected date range."
    );
  });

  it("names the Summary trend chart without making it a tab stop inside its link", () => {
    render(
      <TimeSeriesChart
        title="Net Worth"
        data={points}
        dataKey="netWorth"
        color="#2eb88a"
        href="/dashboard/net-worth"
      />
    );

    // The link is named for the card alone. Left to its content it would also
    // take the chart's <title> and read "Net Worth Net Worth".
    const link = screen.getByRole("link", { name: "Net Worth" });
    const svg = link.querySelector("svg.recharts-surface")!;
    expect(svg).toHaveAccessibleName("Net Worth");
    expect(descOf(svg)).toBe("Line chart of net worth across the selected date range.");

    // The link is the one tab stop. (recharts' tooltip wrapper carries
    // tabindex="-1", which is focusable by script but not by Tab.)
    expect(svg).not.toHaveAttribute("role", "application");
    expect(link.querySelectorAll("[tabindex]:not([tabindex='-1'])")).toHaveLength(0);
  });

  it("keeps the trend chart a named tab stop when it is not a link", () => {
    render(<TimeSeriesChart title="Net Worth" data={points} dataKey="netWorth" color="#2eb88a" />);

    expect(screen.getByRole("application", { name: "Net Worth" })).toHaveAttribute(
      "tabindex",
      "0"
    );
  });

  // Treemap drops `title`/`desc`, so the name sits on a role="img" wrapper.
  it.each([
    {
      name: "Asset Allocation",
      chart: <AssetAllocationChart data={assetAllocation} />,
      desc: "Treemap of asset balances by account type, each tile sized by its balance and grouped by account category.",
    },
    {
      name: "Liability Allocation",
      chart: <LiabilityAllocationChart data={liabilityAllocation} />,
      desc: "Treemap of liability balances by account type, each tile sized by its balance and grouped by account category.",
    },
  ])("names the $name treemap through an image wrapper", ({ name, chart, desc }) => {
    render(chart);

    const image = screen.getByRole("img", { name });
    expect(image).toHaveAccessibleDescription(desc);
    expect(image.querySelector("svg.recharts-surface")).toBeInTheDocument();
    expect(cardTitle(name)).toBeInTheDocument();
  });

  it("leaves an empty treemap's message readable rather than inside an image", () => {
    render(
      <AssetAllocationChart data={{ ...assetAllocation, totalAssets: 0, byCategory: [] }} />
    );

    expect(screen.queryByRole("img")).not.toBeInTheDocument();
    expect(screen.getByText("No asset balances in the selected range.")).toBeInTheDocument();
  });
});

describe("the month-by-month budget chart (#560)", () => {
  /** January 2026 on, one month per `[spent, cap, overBy]`; `null` is a gap. */
  const months = (...figures: ([number, number, number] | null)[]): BudgetChartMonth[] =>
    figures.map((figure, i) => {
      const month = shiftMonth("2026-01", i);
      if (figure === null) return { month, period: null, spent: null, cap: null, overBy: null };
      const [spent, cap, overBy] = figure;
      return { month, period: "month", spent, cap, overBy };
    });
  // Under its cap, exactly at it, a gap, a cent over, and well over.
  const year = months([400, 600, 0], [600, 600, 0], null, [600.01, 600, 0.01], [900, 800, 100]);
  /** January 2026 on, each month over its cap: `m` is monthly, `y` yearly, `-` a gap. */
  const periods = (pattern: string): BudgetChartMonth[] =>
    months(...[...pattern].map((p) => (p === "-" ? null : ([800, 600, 200] as [number, number, number])))).map(
      (entry, i) =>
        entry.period !== null && pattern[i] === "y" ? { ...entry, period: "year" } : entry
    );

  /**
   * Draws the chart for someone who prefers reduced motion, or not. A bar's
   * icon isn't drawn until its animation ends, which takes a second or two here.
   */
  const draw = (entries: BudgetChartMonth[], { reducedMotion = true } = {}) => {
    const { matchMedia } = window;
    vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
      ...matchMedia(query),
      matches: reducedMotion && query === "(prefers-reduced-motion: reduce)",
    }));
    const { container, rerender } = render(<BudgetHistoryChart category="Dining" months={entries} />);
    const svg = screen.getByRole("application", { name: "Month by month" });
    return {
      container,
      rerender,
      svg,
      bars: [...svg.querySelectorAll(".recharts-bar-rectangle path")],
      icons: [...svg.querySelectorAll(".lucide-circle-alert")],
      capLines: [...svg.querySelectorAll("path[stroke='var(--card)'], path[stroke='var(--foreground)']")],
    };
  };
  const size = (element: Element, name: string) => Number(element.getAttribute(name));
  /** The period switches' lines and labels, and the plot they're placed around. */
  const switchesIn = (svg: Element) => {
    const grid = [...svg.querySelectorAll(".recharts-cartesian-grid-horizontal line")];
    const ys = grid.map((line) => size(line, "y1"));
    return {
      lines: [...svg.querySelectorAll("line[stroke='var(--muted-foreground)']")],
      labels: [...svg.querySelectorAll("text[stroke='var(--card)']")],
      plot: {
        left: size(grid[0], "x1"),
        right: size(grid[0], "x2"),
        top: Math.min(...ys),
        bottom: Math.max(...ys),
      },
    };
  };
  const RED = "var(--destructive)";
  const BLUE = "#2662d9";

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("is named for its card and says what it plots and where the table is", () => {
    const { svg } = draw(year);
    expect(descOf(svg)).toBe(
      "Bar chart of spending on Dining against its cap, one bar per month. The table after it lists every month."
    );
  });

  it("draws a bar per month with a budget, red only past the cap, and none in a gap", () => {
    const { bars } = draw(year);
    expect(bars.map((bar) => bar.getAttribute("fill"))).toEqual([BLUE, BLUE, RED, RED]);
  });

  it("puts one icon over each month past its cap, centered on its bar", () => {
    const { bars, icons } = draw(year);
    const middle = (element: Element) => size(element, "x") + size(element, "width") / 2;
    expect(icons).toHaveLength(2);
    icons.forEach((icon, i) => {
      const bar = bars[i + 2];
      expect(middle(icon)).toBeCloseTo(middle(bar));
      expect(size(icon, "y") + size(icon, "height")).toBeLessThan(size(bar, "y"));
    });
  });

  it("leaves room for the icon over a bar that reaches the top tick", () => {
    const { bars, icons } = draw(months([800, 600, 200]));
    const [gridTop] = document.querySelectorAll(".recharts-cartesian-grid-horizontal line:last-child");
    expect(size(bars[0], "y")).toBeCloseTo(size(gridTop, "y1"));
    expect(size(icons[0], "y")).toBeGreaterThanOrEqual(0);
  });

  it("keeps icons as narrow as their bars, and the last label whole, over a long span", () => {
    const { svg, bars, icons } = draw(months(...Array(120).fill([900, 800, 100])));
    expect(icons).toHaveLength(120);
    expect(size(icons[0], "width")).toBeLessThan(16);
    expect(size(icons[0], "width")).toBeLessThanOrEqual(size(bars[0], "width"));
    // "Dec 2035" is about 56 px wide in the app's font, centered on its column.
    const label = [...svg.querySelectorAll(".recharts-xAxis-tick-labels text")].at(-1)!;
    expect(label).toHaveTextContent("Dec 2035");
    expect(size(label, "x") + 28).toBeLessThanOrEqual(size(svg, "width"));
  });

  it("draws the cap line over the bars, outline first, with a break at the gap", () => {
    const { svg, bars, capLines } = draw(year);
    const [outline, line] = capLines;
    expect(capLines.map((path) => path.getAttribute("stroke"))).toEqual([
      "var(--card)",
      "var(--foreground)",
    ]);
    expect(size(outline, "stroke-width")).toBeGreaterThan(size(line, "stroke-width"));
    expect(line.getAttribute("d")!.match(/M/g)).toHaveLength(2);
    expect(outline.getAttribute("d")).toBe(line.getAttribute("d"));
    // Recharts' own line is there for the axis alone.
    expect(svg.querySelector(".recharts-line")).toBeNull();
    // SVG has no z-index: what comes later is on top.
    const order = bars.at(-1)!.compareDocumentPosition(outline);
    expect(order & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("starts its axis at zero and fits a cap well above the bars, and a refund below it", () => {
    const ticks = (svg: Element) =>
      [...svg.querySelectorAll(".recharts-yAxis-tick-labels text")].map((t) => t.textContent);
    const { svg } = draw(months([390, 800, 0], [400, 800, 0]));
    expect(ticks(svg)).toEqual([0, 200, 400, 600, 800].map(formatCurrencyCompact));
    vi.restoreAllMocks();
    cleanup();
    expect(ticks(draw(months([-80, 600, 0])).svg)[0]).toMatch(/^-/);
  });

  it("gives each month's words in the tooltip as the arrow keys move, a gap's too", () => {
    const { container, svg } = draw(year);
    const words = () =>
      [...container.querySelectorAll(".recharts-tooltip-wrapper p")].map((p) => p.textContent);
    fireEvent.focus(svg);
    // As wide as the other charts' tooltips, or "No budget" makes a narrow one.
    expect(container.querySelector(".recharts-tooltip-wrapper > div")).toHaveClass("min-w-32");
    const seen = [words()];
    for (let i = 1; i < year.length; i++) {
      fireEvent.keyDown(svg, { key: "ArrowRight" });
      seen.push(words());
    }
    expect(seen).toEqual([
      ["January 2026", "$400.00 of $600.00"],
      ["February 2026", "$600.00 of $600.00"],
      ["March 2026", "No budget"],
      ["April 2026", "$600.01 of $600.00", "Over by $0.01"],
      ["May 2026", "$900.00 of $800.00", "Over by $100.00"],
    ]);
  });

  it.each([true, false])("redraws for a shorter span (reduced motion: %s)", (reducedMotion) => {
    const { rerender, svg } = draw(year, { reducedMotion });
    rerender(<BudgetHistoryChart category="Travel" months={months([700, 600, 100])} />);
    const labels = [...svg.querySelectorAll(".recharts-xAxis-tick-labels text")];
    expect(labels.map((label) => label.textContent)).toEqual(["Jan 2026"]);
    expect(svg.querySelectorAll(".lucide-circle-alert")).toHaveLength(reducedMotion ? 1 : 0);
  });

  it("keeps its icons when redrawn with the same months, and hides them for new ones", async () => {
    const { rerender, svg } = draw(year, { reducedMotion: false });
    const icons = () => svg.querySelectorAll(".lucide-circle-alert").length;
    expect(icons()).toBe(0);
    await waitFor(() => expect(icons()).toBe(2), { timeout: 5000 });
    rerender(<BudgetHistoryChart category="Dining" months={structuredClone(year)} />);
    expect(icons()).toBe(2);
    rerender(<BudgetHistoryChart category="Travel" months={months([700, 600, 100])} />);
    expect(icons()).toBe(0);
  }, 10_000);

  it.each([
    ["monthly to yearly", "mmyy", ["Yearly from Mar 2026"]],
    ["yearly to monthly", "yym", ["Monthly from Mar 2026"]],
    ["a switch across a gap", "m--y", ["Yearly from Apr 2026"]],
    ["two in a row", "mym", ["Yearly from Feb 2026", "Monthly from Mar 2026"]],
    ["one period throughout", "m-m", []],
  ])("labels each period switch: %s", (_, pattern, expected) => {
    const { lines, labels } = switchesIn(draw(periods(pattern)).svg);
    expect(labels.map((label) => label.textContent)).toEqual(expected);
    expect(lines).toHaveLength(expected.length);
  });

  // The middle column of five has its center right of the chart's, but not its start.
  it.each([
    ["the second column", "myyyyyy", 1, "start"],
    ["the middle one of five", "mmyyy", 2, "start"],
    ["one between the chart's center and the plot's", "mmmmmmmmmmyyyyyyyyyyy", 10, "end"],
    ["the last column", "mmmmmy", 5, "end"],
  ])("draws a switch in %s at its start, its label on the roomier side", (_, pattern, column, anchor) => {
    const { lines, labels, plot } = switchesIn(draw(periods(pattern)).svg);
    const x = plot.left + ((plot.right - plot.left) * column) / pattern.length;
    expect(size(lines[0], "x1")).toBeCloseTo(x);
    expect(size(lines[0], "x2")).toBeCloseTo(x);
    expect(size(lines[0], "y2")).toBeCloseTo(plot.bottom);
    expect(labels[0]).toHaveAttribute("text-anchor", anchor);
    expect(size(labels[0], "x")).toBeCloseTo(anchor === "end" ? x - 3 : x + 3);
  });

  it("gives each switch a row over the icons, with every line under every label", () => {
    const { svg, icons } = draw(periods("mym"));
    const { lines, labels, plot } = switchesIn(svg);
    // A label's `y` is its baseline: 11 px type rises about 10 above it and falls 3 below.
    const [first, second] = labels.map((label) => size(label, "y"));
    expect(first - 10).toBeGreaterThanOrEqual(0);
    expect(second - 10).toBeGreaterThanOrEqual(first + 3);
    expect(Math.min(...icons.map((icon) => size(icon, "y")))).toBeGreaterThanOrEqual(second + 3);
    // The bars reach the top tick, so the icons are as high as they go.
    expect(size(icons[0], "y") + size(icons[0], "height")).toBeLessThan(plot.top);
    // Each line starts in its own label's row.
    expect(size(lines[0], "y1")).toBeLessThan(first);
    expect(size(lines[1], "y1")).toBeGreaterThanOrEqual(first);
    expect(size(lines[1], "y1")).toBeLessThan(second);
    for (const line of lines) {
      const order = line.compareDocumentPosition(labels[0]);
      expect(order & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
  });

  it("draws each switch's line dashed, and its label small enough to fit, over an outline", () => {
    const { lines, labels } = switchesIn(draw(periods("mym")).svg);
    expect([lines.length, labels.length]).toEqual([2, 2]);
    // Dashes tell it from the cap line.
    for (const line of lines) expect(line).toHaveAttribute("stroke-dasharray", "4 3");
    for (const label of labels) {
      // Any bigger, and the widest label is cut off on a 320 px screen.
      expect(label).toHaveAttribute("font-size", "11");
      expect(label).toHaveAttribute("fill", "var(--foreground)");
      // The outline clears a neighbor's line, and is painted first, or it covers the text.
      expect(size(label, "stroke-width")).toBeGreaterThanOrEqual(3);
      expect(label).toHaveAttribute("paint-order", "stroke");
    }
  });

  it("keeps a switch's line over the highlight on the months beside it, and under the cap line", () => {
    const { svg, capLines } = draw(periods("mmy"));
    const [line] = switchesIn(svg).lines;
    const follows = (later: Element, earlier: Element) =>
      earlier.compareDocumentPosition(later) & Node.DOCUMENT_POSITION_FOLLOWING;
    fireEvent.focus(svg);
    // February, whose highlight ends at the line, then March, whose starts there.
    for (const edge of ["end", "start"]) {
      fireEvent.keyDown(svg, { key: "ArrowRight" });
      const highlight = svg.querySelector(".recharts-tooltip-cursor")!;
      const start = size(highlight, "x");
      const x = edge === "start" ? start : start + size(highlight, "width");
      expect(x).toBeCloseTo(size(line, "x1"));
      expect(follows(line, highlight)).toBeTruthy();
      // An outline would show between the dashes, as a solid line.
      expect(highlight).toHaveAttribute("stroke", "none");
    }
    expect(follows(capLines[0], line)).toBeTruthy();
  });

  it("grows by each switch's row, so many of them don't squeeze the plot on a phone", () => {
    const minHeight = (pattern: string) => {
      const { container } = draw(periods(pattern));
      const chart = container.querySelector<HTMLElement>("[data-slot='chart']")!;
      return parseInt(chart.style.minHeight);
    };
    expect(minHeight("mmm")).toBe(224);
    vi.restoreAllMocks();
    cleanup();
    expect(minHeight("mymymymymymym")).toBe(224 + 12 * 14);
  });

  it("keeps its icons when a budget with a switch is redrawn, and drops the switch with its row", async () => {
    // A switch the old scale can't place would be drawn at NaN, for one render. React
    // logs that only once per attribute in the whole file, so look for it being set.
    const setAttribute = vi.spyOn(Element.prototype, "setAttribute");
    const logged = vi.spyOn(console, "error");
    const { rerender, svg } = draw(periods("mmy"), { reducedMotion: false });
    const icons = () => svg.querySelectorAll(".lucide-circle-alert").length;
    await waitFor(() => expect(icons()).toBe(3), { timeout: 5000 });
    const { top } = switchesIn(svg).plot;
    rerender(<BudgetHistoryChart category="Dining" months={periods("mmy")} />);
    expect(icons()).toBe(3);
    // Other months too, which the old scale can't place.
    rerender(<BudgetHistoryChart category="Travel" months={months([800, 600, 200])} />);
    const { lines, labels, plot } = switchesIn(svg);
    expect([...lines, ...labels]).toEqual([]);
    expect(plot.top).toBeLessThan(top);
    rerender(<BudgetHistoryChart category="Dining" months={periods("mmy")} />);
    expect(switchesIn(svg).labels.map((label) => label.textContent)).toEqual([
      "Yearly from Mar 2026",
    ]);
    expect(setAttribute.mock.calls.filter(([, value]) => String(value) === "NaN")).toEqual([]);
    expect(logged).not.toHaveBeenCalled();
  }, 10_000);

  it("names its three marks, the last with both of its signs", () => {
    draw(year);
    const items = screen.getAllByRole("listitem");
    expect(items.map((item) => item.textContent)).toEqual(["Spent", "Cap", "Over its cap"]);
    expect(items[2].querySelector("span")?.style.backgroundColor).toBe(RED);
    expect(items[2].querySelector(".lucide-circle-alert")).toBeInTheDocument();
  });

  it("draws the bars in full at once with reduced motion, and grows them without it", () => {
    const { bars } = draw(year);
    expect(size(bars[0], "height") / size(bars[1], "height")).toBeCloseTo(400 / 600);
    vi.restoreAllMocks();
    cleanup();
    expect(draw(year, { reducedMotion: false }).bars).toHaveLength(0);
  });
});
