import { describe, it, expect } from "vitest";
import { render, screen, within } from "@testing-library/react";
import { BudgetChartTable } from "@/components/accounting/budget-chart-table";
import type { BudgetChartMonth } from "@/components/accounting/budget-chart-view";
import type { BudgetPeriod } from "@/lib/validations/budget";

// Issue #560 (AC12): the month-by-month chart's figures, for a screen reader.

const entry = (
  month: string,
  period: BudgetPeriod,
  spent: number,
  cap: number,
  overBy = 0
): BudgetChartMonth => ({ month, period, spent, cap, overBy });

const months: BudgetChartMonth[] = [
  entry("2026-01", "month", 472.1, 600),
  entry("2026-02", "month", 600, 600),
  entry("2026-03", "month", 672.4, 600, 72.4),
  { month: "2026-04", period: null, spent: null, cap: null, overBy: null },
  entry("2026-05", "month", -25, 600),
  entry("2026-06", "year", 3140, 2400, 740),
];

const text = (cells: HTMLElement[]) => cells.map((cell) => cell.textContent);

describe("BudgetChartTable (#560 AC12)", () => {
  it("lists every month's budget, spending, cap, and amount over", () => {
    render(<BudgetChartTable category="Dining" months={months} />);
    const rows = screen.getAllByRole("row").slice(1);
    expect(rows.map((row) => text([...row.children] as HTMLElement[]))).toEqual([
      ["January 2026", "Monthly", "$472.10", "$600.00", ""],
      ["February 2026", "Monthly", "$600.00", "$600.00", ""],
      ["March 2026", "Monthly", "$672.40", "$600.00", "$72.40"],
      ["April 2026", "No budget", "", "", ""],
      ["May 2026", "Monthly", "-$25.00", "$600.00", ""],
      ["June 2026", "Yearly", "$3,140.00", "$2,400.00", "$740.00"],
    ]);
  });

  it("heads each column, and each row with its month", () => {
    render(<BudgetChartTable category="Dining" months={months} />);
    expect(text(screen.getAllByRole("columnheader"))).toEqual([
      "Month",
      "Budget",
      "Spent",
      "Cap",
      "Over by",
    ]);
    const [, january] = screen.getAllByRole("row");
    expect(within(january).getByRole("rowheader")).toHaveTextContent("January 2026");
    expect(screen.getAllByRole("rowheader")).toHaveLength(months.length);
  });

  it.each([
    ["one month", months.slice(0, 1), "Dining by month, January 2026"],
    ["one year", months, "Dining by month, January–June 2026"],
    [
      "two years",
      [entry("2025-12", "month", 0, 600), ...months],
      "Dining by month, December 2025–June 2026",
    ],
  ])("is named after its category and span: %s", (_, shown, name) => {
    render(<BudgetChartTable category="Dining" months={shown} />);
    expect(screen.getByRole("table", { name })).toBeInTheDocument();
  });

  // sr-only is positioned absolutely, so without a relative parent it's placed
  // against the page. A box that scrolls would be a Tab stop with nothing to see.
  it("is hidden from sight in a wrapper that can't widen the page or take focus", () => {
    const { container } = render(<BudgetChartTable category="Dining" months={months} />);
    const hidden = screen.getByRole("table").parentElement!;
    expect(hidden).toHaveClass("sr-only");
    expect(hidden.parentElement).toHaveClass("relative");
    expect(container.querySelector("[class*='overflow-'], [tabindex]")).toBeNull();
  });
});
