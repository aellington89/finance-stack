import { describe, it, expect } from "vitest";
import { render, screen, within } from "@testing-library/react";
import { BudgetProgressCard } from "@/components/accounting/budget-progress-card";
import { RANGE_COLORS } from "@/components/charts/range-colors";
import type { BudgetProgress } from "@/lib/queries/budgets";

// Issue #543. All figures synthetic.

let nextId = 1;
const row = (overrides: Partial<BudgetProgress> = {}): BudgetProgress => ({
  transactionCategoryId: nextId++,
  category: "Groceries",
  period: "month",
  cap: 600,
  actual: 472.1,
  ...overrides,
});

const renderCard = (rows: BudgetProgress[]) =>
  render(<BudgetProgressCard rows={rows} monthLabel="December 2026" year="2026" />);

/** Each budget's list item, in the order the card shows them. */
const items = () => screen.getAllByRole("listitem");
const itemFor = (category: string) =>
  items().find((li) => within(li).queryByText(category, { selector: "span" }))!;

describe("BudgetProgressCard", () => {
  it("shows a gauge per budget with its figures and period (AC1)", () => {
    renderCard([row()]);

    expect(screen.getByText("Spending vs. budget")).toBeInTheDocument();
    // $472.10 of $600.00 is 78.68 %, rounded down while under the cap.
    expect(screen.getByRole("img", { name: "Groceries: 78%" })).toBeInTheDocument();
    const item = itemFor("Groceries");
    expect(within(item).getByText("$472.10 of $600.00 · Monthly")).toBeInTheDocument();
    expect(within(item).getByText("$127.90 left")).toBeInTheDocument();
    expect(within(item).queryByText(/Over by/)).not.toBeInTheDocument();
  });

  it("names both periods when there are both kinds (AC1)", () => {
    renderCard([row(), row({ category: "Travel", period: "year", cap: 5000, actual: 1200 })]);
    expect(
      screen.getByText("Monthly budgets: December 2026. Yearly budgets: 2026.")
    ).toBeInTheDocument();
    expect(
      within(itemFor("Travel")).getByText("$1,200.00 of $5,000.00 · Yearly")
    ).toBeInTheDocument();
  });

  it("names only the monthly period when every budget is monthly (AC1)", () => {
    renderCard([row()]);
    expect(screen.getByText("Monthly budgets: December 2026.")).toBeInTheDocument();
    expect(screen.queryByText(/Yearly budgets/)).not.toBeInTheDocument();
  });

  it("names only the yearly period when every budget is yearly (AC1)", () => {
    renderCard([row({ period: "year" })]);
    expect(screen.getByText("Yearly budgets: 2026.")).toBeInTheDocument();
    expect(screen.queryByText(/Monthly budgets/)).not.toBeInTheDocument();
  });

  it("renders nothing with no budgets, leaving the tab to the Budgets card", () => {
    const { container } = renderCard([]);
    expect(container).toBeEmptyDOMElement();
  });

  it("says a budget over its cap is over in words and an icon, not only color (AC3)", () => {
    renderCard([row({ actual: 672.4 })]);

    const item = itemFor("Groceries");
    const over = within(item).getByText("Over by $72.40");
    expect(over.closest(".text-destructive")).not.toBeNull();
    const icon = over.closest(".text-destructive")!.querySelector("svg");
    expect(icon).toHaveAttribute("aria-hidden", "true");
    expect(within(item).queryByText(/left$/)).not.toBeInTheDocument();
    // 112.07 % rounds up once over the cap.
    expect(screen.getByRole("img", { name: "Groceries: 113%" })).toBeInTheDocument();
  });

  it("lists budgets by percent used, every over-budget one first, ties by name (AC3)", () => {
    renderCard([
      row({ category: "Dining", actual: 100 }),
      row({ category: "Travel", actual: 700 }),
      row({ category: "Books", actual: 100 }),
      row({ category: "Fuel", actual: 590 }),
    ]);
    // Each gauge's accessible name: the category and its reading.
    const order = items().map((li) => li.querySelector("svg title")!.textContent);
    expect(order).toEqual(["Travel: 117%", "Fuel: 98%", "Books: 16%", "Dining: 16%"]);
  });

  it("draws 80.5 % in the yellow range while its label reads 80% (AC4)", () => {
    // The gauge's value is the unrounded percent, so its color agrees with the
    // budget's state even where the label rounds down out of that range.
    const { container } = renderCard([row({ cap: 1000, actual: 805 })]);
    const label = container.querySelector("svg text")!;
    expect(label).toHaveTextContent("80%");
    expect(label).toHaveAttribute("fill", RANGE_COLORS.yellow);
  });

  it("reads exactly at the cap as 100% with nothing left, not over (AC4)", () => {
    renderCard([row({ actual: 600 })]);
    const item = itemFor("Groceries");
    expect(screen.getByRole("img", { name: "Groceries: 100%" })).toBeInTheDocument();
    expect(within(item).getByText("$0.00 left")).toBeInTheDocument();
    expect(within(item).queryByText(/Over by/)).not.toBeInTheDocument();
  });

  it("shows the real percent past the end of the scale (AC5)", () => {
    const { container } = renderCard([row({ cap: 100, actual: 212 })]);
    expect(screen.getByRole("img", { name: "Groceries: 212%" })).toBeInTheDocument();
    expect(container.querySelector("svg text")).toHaveAttribute("fill", RANGE_COLORS.red);
    expect(within(itemFor("Groceries")).getByText("Over by $112.00")).toBeInTheDocument();
  });

  it("reads 0% and shows the negative net when refunds exceed spending (AC6)", () => {
    renderCard([row({ actual: -20 })]);
    const item = itemFor("Groceries");
    expect(screen.getByRole("img", { name: "Groceries: 0%" })).toBeInTheDocument();
    expect(within(item).getByText("-$20.00 of $600.00 · Monthly")).toBeInTheDocument();
    expect(within(item).getByText("$620.00 left")).toBeInTheDocument();
  });
});
