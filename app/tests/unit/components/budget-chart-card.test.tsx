import { beforeEach, describe, it, expect, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useRouter, useSearchParams } from "next/navigation";
import { BudgetChartCard } from "@/components/accounting/budget-chart-card";
import type { BudgetChartMonth, BudgetChartState } from "@/components/accounting/budget-chart-view";
import { BudgetHistoryChart } from "@/components/charts/budget-history-chart";

// Issue #560: the Budget tab's month-by-month card, in each of its states.

// The real one draws nothing under jsdom, and chart-accessible-names.test.tsx
// checks what it draws. Here it's whether there's a chart, and of what.
vi.mock("@/components/charts/budget-history-chart", () => ({
  BudgetHistoryChart: vi.fn(() => <div data-testid="chart" />),
}));
beforeEach(() => vi.mocked(BudgetHistoryChart).mockClear());

const PATH = "/dashboard/accounting/budget";

const options = [
  { id: 12, name: "Dining" },
  { id: 15, name: "Travel" },
];

const monthly = (month: string, spent: number): BudgetChartMonth => ({
  month,
  period: "month",
  spent,
  cap: 600,
  overBy: Math.max(0, spent - 600),
});

/** Over its cap in one of two months, with none in force in February. */
const months: BudgetChartMonth[] = [
  monthly("2026-01", 700),
  { month: "2026-02", period: null, spent: null, cap: null, overBy: null },
  monthly("2026-03", 500),
];

type Figures = Extract<BudgetChartState, { kind: "figures" }>;
const figures = (over: Partial<Figures> = {}): Figures => ({
  kind: "figures",
  from: "2026-01",
  to: "2026-03",
  options,
  selected: 12,
  months,
  ...over,
});
const unlisted = (name: string | null): BudgetChartState => ({
  kind: "unlisted",
  from: "2026-01",
  to: "2026-03",
  options,
  name,
});
const none: BudgetChartState = { kind: "none", from: "2026-04", to: "2026-05" };
const error: BudgetChartState = {
  kind: "error",
  message: "Choose dates from March 2026 to December 2026.",
};

const router = () => vi.mocked(vi.mocked(useRouter).mock.results.at(-1)!.value);
const picker = () => screen.queryByRole("combobox", { name: "Category" });
const dateRange = () => screen.getByRole("button", { name: "Last 12 months (default)" });
const message = (container: HTMLElement) => {
  const live = container.querySelectorAll("[aria-live]");
  expect(live).toHaveLength(1);
  expect(live[0]).toHaveAttribute("aria-live", "polite");
  return live[0];
};

function expectNoChart() {
  expect(screen.queryByTestId("chart")).not.toBeInTheDocument();
  expect(screen.queryByRole("table")).not.toBeInTheDocument();
  expect(screen.queryByText(/each bar is/)).not.toBeInTheDocument();
}

async function clearDateRange() {
  const user = userEvent.setup();
  await user.click(dateRange());
  await user.click(await screen.findByRole("button", { name: "Clear" }));
}

describe("BudgetChartCard (#560)", () => {
  it("renders nothing with no category budget ever set (AC14)", () => {
    const { container } = render(<BudgetChartCard state={{ kind: "hidden" }} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("charts the category under its controls, and sums it up in words (AC11)", () => {
    const { container } = render(<BudgetChartCard state={figures()} />);
    expect(screen.getByText("Month by month")).toBeInTheDocument();
    const controls = within(screen.getByRole("group", { name: "Month by month" }));
    const category = controls.getByRole("combobox", { name: "Category" });
    expect(category).toHaveTextContent(/^Dining/);
    const range = controls.getByRole("button", { name: "Last 12 months (default)" });
    const bars = screen.getByText(
      "January–March 2026. Monthly budget: each bar is the month's spending."
    );
    // The order they're read and tabbed in: the picker, the date range, the line about the bars.
    expect(category.compareDocumentPosition(range)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(range.compareDocumentPosition(bars)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(message(container)).toHaveTextContent(
      /^Dining, January–March 2026: over its cap in 1 of 2 months with a monthly budget\.$/
    );
    expect(vi.mocked(BudgetHistoryChart).mock.lastCall?.[0]).toEqual({
      category: "Dining",
      months,
    });
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("reads No budget in the table for a month with none in force (AC3)", () => {
    render(<BudgetChartCard state={figures()} />);
    const table = screen.getByRole("table", { name: "Dining by month, January–March 2026" });
    expect(within(table).getByRole("row", { name: /^February 2026/ })).toHaveTextContent(
      /^February 2026No budget$/
    );
  });

  it("keeps the category on screen in a new date range, the default included (AC9)", async () => {
    // Travel is the default here: the address has no category.
    vi.mocked(useSearchParams).mockReturnValue(
      new URLSearchParams("month=2026-02") as unknown as ReturnType<typeof useSearchParams>
    );
    render(<BudgetChartCard state={figures({ selected: 15 })} />);
    await clearDateRange();
    expect(router().push).toHaveBeenCalledExactlyOnceWith(`${PATH}?month=2026-02&category=15`, {
      scroll: false,
    });
  });

  it.each([
    ["one with no budget in the span", "Dining", "Dining"],
    ["one that isn't a category", null, "That category"],
  ])("charts nothing for %s, and offers the others (AC9)", async (_, name, named) => {
    const { container } = render(<BudgetChartCard state={unlisted(name)} />);
    expect(message(container).textContent).toBe(
      `${named} had no budget from January to March 2026. Choose another category.`
    );
    expectNoChart();
    expect(picker()).toHaveTextContent(/^Choose a category/);
    await userEvent.click(picker()!);
    const listed = await screen.findAllByRole("option");
    expect(listed.map((option) => option.textContent)).toEqual(["Dining", "Travel"]);
  });

  it("says no budgets were in force in the span, with no picker (AC14)", () => {
    const { container } = render(<BudgetChartCard state={none} />);
    expect(message(container).textContent).toBe(
      "No budgets were in force from April to May 2026."
    );
    expectNoChart();
    expect(picker()).not.toBeInTheDocument();
    expect(dateRange()).toBeInTheDocument();
  });

  it("shows why a date range can't be shown, with the range still there (AC8)", () => {
    const { container } = render(<BudgetChartCard state={error} />);
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("Invalid date range");
    expect(alert).toHaveTextContent("Choose dates from March 2026 to December 2026.");
    // The alert speaks, so the live region doesn't.
    expect(message(container).textContent).toBe("");
    expectNoChart();
    expect(picker()).not.toBeInTheDocument();
    expect(dateRange()).toBeInTheDocument();
  });

  it.each([
    ["unlisted", unlisted("Dining")],
    ["none", none],
    ["error", error],
  ])("adds no category to a new date range with no chart: %s (AC9)", async (_, state) => {
    render(<BudgetChartCard state={state} />);
    await clearDateRange();
    expect(router().push).toHaveBeenCalledExactlyOnceWith(PATH, { scroll: false });
  });

  // A live region speaks only when its own text changes.
  it("changes the text of one live region with the category and the months (AC11)", () => {
    const { container, rerender } = render(<BudgetChartCard state={figures()} />);
    const live = message(container);
    const said = [live.textContent];
    const next = (state: BudgetChartState) => {
      rerender(<BudgetChartCard state={state} />);
      expect(message(container)).toBe(live);
      said.push(live.textContent);
    };
    next(figures({ selected: 15 }));
    // The same counts again, over other months.
    const later = months.map((entry, i) => ({ ...entry, month: `2026-0${i + 4}` }));
    next(figures({ selected: 15, from: "2026-04", to: "2026-06", months: later }));
    next(error);
    next(none);
    next(unlisted("Travel"));
    next(figures());
    const counts = "over its cap in 1 of 2 months with a monthly budget.";
    expect(said).toEqual([
      `Dining, January–March 2026: ${counts}`,
      `Travel, January–March 2026: ${counts}`,
      `Travel, April–June 2026: ${counts}`,
      "",
      "No budgets were in force from April to May 2026.",
      "Travel had no budget from January to March 2026. Choose another category.",
      `Dining, January–March 2026: ${counts}`,
    ]);
  });

  it("keeps focus on the date range through every state", () => {
    const { rerender } = render(<BudgetChartCard state={figures()} />);
    const button = dateRange();
    button.focus();
    for (const state of [error, figures(), none, unlisted("Dining"), error, none, figures()]) {
      rerender(<BudgetChartCard state={state} />);
      expect(dateRange()).toBe(button);
      expect(document.activeElement).toBe(button);
    }
  });

  it("keeps focus on the picker when it goes to or from a category it doesn't list", () => {
    const { rerender } = render(<BudgetChartCard state={unlisted("Dining")} />);
    const combobox = picker()!;
    combobox.focus();
    for (const state of [figures(), unlisted(null)]) {
      rerender(<BudgetChartCard state={state} />);
      expect(picker()).toBe(combobox);
      expect(document.activeElement).toBe(combobox);
    }
  });
});
