import { describe, it, expect } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { BudgetProgressCard } from "@/components/accounting/budget-progress-card";
import { RANGE_COLORS } from "@/components/charts/range-colors";
import type { BudgetProgress, BudgetTotalProgress } from "@/lib/queries/budgets";

// Issues #543, #544 and #555; untagged ACs are #543's. All figures synthetic.

let nextId = 1;
const row = (overrides: Partial<BudgetProgress> = {}): BudgetProgress => ({
  transactionCategoryId: nextId++,
  category: "Groceries",
  period: "month",
  cap: 600,
  actual: 472.1,
  ...overrides,
});

// The current month is December 2026, and budgets go back to March.
const BOUNDS = { current: "2026-12", earliest: "2026-03" };

/**
 * The card on a month (the current one unless given), with these figures and,
 * when given, the monthly total in force in it.
 */
const renderCard = (
  rows: BudgetProgress[],
  month = BOUNDS.current,
  total: BudgetTotalProgress | null = null
) =>
  render(
    <BudgetProgressCard state={{ kind: "figures", rows, total }} month={month} {...BOUNDS} />
  );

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

  it("renders nothing with no budget ever set, leaving the tab to the list (#544 AC4)", () => {
    const { container } = render(
      <BudgetProgressCard
        state={{ kind: "figures", rows: [], total: null }}
        month="2026-12"
        current="2026-12"
        earliest={null}
      />
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("keeps #543's description and figures on the current month (#544 AC8)", () => {
    renderCard([row(), row({ category: "Travel", period: "year", cap: 5000, actual: 1200 })]);
    expect(
      screen.getByText("Monthly budgets: December 2026. Yearly budgets: 2026.")
    ).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "Groceries: 78%" })).toBeInTheDocument();
    expect(screen.getByRole("navigation", { name: "Budget month" })).toBeInTheDocument();
  });

  it("names an earlier month's windows: the month, and its year to date (#544 AC2)", () => {
    renderCard([row(), row({ category: "Travel", period: "year", cap: 5000, actual: 1200 })], "2026-11");
    expect(
      screen.getByText("Monthly budgets: November 2026. Yearly budgets: January–November 2026.")
    ).toBeInTheDocument();
    expect(
      within(screen.getByRole("navigation", { name: "Budget month" })).getByText("November 2026")
    ).toBeInTheDocument();
  });

  it("names a January's yearly window as the month alone (#544 AC2)", () => {
    render(
      <BudgetProgressCard
        state={{ kind: "figures", rows: [row({ period: "year" })], total: null }}
        month="2026-01"
        current="2026-12"
        earliest="2025-06"
      />
    );
    expect(screen.getByText("Yearly budgets: January 2026.")).toBeInTheDocument();
  });

  it("says an earlier month had no budget in force, and keeps the month controls (#544 AC4)", () => {
    renderCard([], "2026-04");
    expect(screen.getByText("No budgets were in force in April 2026.")).toBeInTheDocument();
    expect(screen.queryByText(/^No category budgets/)).not.toBeInTheDocument();
    expect(screen.queryByRole("list")).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Previous month: March 2026" })).toBeInTheDocument();
  });

  it("says no budget is in force this month once every one is stopped, keeping ‹ (#544 AC4)", () => {
    renderCard([]);
    expect(screen.getByText("No budgets are in force in December 2026.")).toBeInTheDocument();
    expect(screen.queryByText(/^No category budgets/)).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Previous month: November 2026" })).toBeInTheDocument();
  });

  it("shows a month that can't be shown as an error with a This month link (#544 AC5)", () => {
    render(
      <BudgetProgressCard
        state={{ kind: "error", message: "Choose a month from March 2026 to December 2026." }}
        month="2026-12"
        {...BOUNDS}
      />
    );
    const alert = screen.getByRole("alert");
    expect(within(alert).getByText("That month can't be shown")).toBeInTheDocument();
    expect(
      within(alert).getByText("Choose a month from March 2026 to December 2026.")
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "This month" })).toHaveAttribute(
      "href",
      "/dashboard/accounting/budget"
    );
    expect(screen.queryByRole("navigation")).not.toBeInTheDocument();
    expect(screen.queryByRole("list")).not.toBeInTheDocument();
  });

  describe("keeps focus in the card after the error's This month (#544 AC7)", () => {
    // Enter on This month, then the current month's figures, as Next renders
    // them on arrival: the error, and the link with it, are gone.
    const pressThisMonthFromError = async (earliest: string) => {
      const user = userEvent.setup();
      const bounds = { current: BOUNDS.current, earliest };
      const { rerender } = render(
        <BudgetProgressCard
          state={{ kind: "error", message: "Choose a month." }}
          month={BOUNDS.current}
          {...bounds}
        />
      );
      screen.getByRole("link", { name: "This month" }).focus();
      await user.keyboard("{Enter}");
      rerender(
        <BudgetProgressCard
          state={{ kind: "figures", rows: [row()], total: null }}
          month={BOUNDS.current}
          {...bounds}
        />
      );
    };

    it("moves focus to ‹", async () => {
      await pressThisMonthFromError(BOUNDS.earliest);
      expect(screen.getByRole("link", { name: "Previous month: November 2026" })).toHaveFocus();
    });

    it("moves focus to the month when both arrows are disabled", async () => {
      await pressThisMonthFromError(BOUNDS.current);
      expect(
        within(screen.getByRole("navigation", { name: "Budget month" })).getByText(
          "December 2026"
        )
      ).toHaveFocus();
    });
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

  // Issue #555: the monthly total's gauge.
  describe("the total spending gauge (#555)", () => {
    const TOTAL = { total: 3000, actual: 2140 };

    it("comes first, ahead of a category over its cap, with its percent and figures (AC1)", () => {
      renderCard([row({ actual: 900 })], BOUNDS.current, TOTAL);

      // $2,140.00 of $3,000.00 is 71.33 %; Groceries is at 150 %.
      const [first, second] = items();
      expect(within(first).getByRole("img", { name: "Total spending: 71%" })).toBeInTheDocument();
      expect(within(first).getByText("$2,140.00 of $3,000.00 · Monthly")).toBeInTheDocument();
      expect(within(first).getByText("$860.00 left")).toBeInTheDocument();
      expect(within(second).getByRole("img", { name: "Groceries: 150%" })).toBeInTheDocument();
      expect(items()).toHaveLength(2);
    });

    it("says a total that's been gone over is over in words and an icon (AC3)", () => {
      renderCard([], BOUNDS.current, { total: 3000, actual: 3250.5 });

      const item = items()[0];
      const over = within(item).getByText("Over by $250.50");
      const icon = over.closest(".text-destructive")!.querySelector("svg");
      expect(icon).toHaveAttribute("aria-hidden", "true");
      expect(within(item).queryByText(/left$/)).not.toBeInTheDocument();
      expect(screen.getByRole("img", { name: "Total spending: 109%" })).toBeInTheDocument();
    });

    it("reads exactly at the total as 100% with nothing left (AC3)", () => {
      renderCard([], BOUNDS.current, { total: 3000, actual: 3000 });
      const item = items()[0];
      expect(within(item).getByRole("img", { name: "Total spending: 100%" })).toBeInTheDocument();
      expect(within(item).getByText("$0.00 left")).toBeInTheDocument();
      expect(within(item).queryByText(/Over by/)).not.toBeInTheDocument();
    });

    it("isn't shown with no total in force, leaving the category gauges (AC4)", () => {
      renderCard([row(), row({ category: "Travel", period: "year", cap: 5000, actual: 1200 })]);
      expect(screen.queryByText("Total spending")).not.toBeInTheDocument();
      const order = items().map((li) => li.querySelector("svg title")!.textContent);
      expect(order).toEqual(["Groceries: 78%", "Travel: 24%"]);
    });

    it("shows a total with no category budget, and says none is in force (AC6)", () => {
      renderCard([], BOUNDS.current, TOTAL);
      expect(items()).toHaveLength(1);
      expect(screen.getByRole("img", { name: "Total spending: 71%" })).toBeInTheDocument();
      expect(
        screen.getByText("No category budgets are in force in December 2026.")
      ).toBeInTheDocument();
      expect(screen.queryByText(/^No budgets/)).not.toBeInTheDocument();
    });

    it("says no category budget was in force on an earlier month with a total (AC6)", () => {
      renderCard([], "2026-09", TOTAL);
      expect(screen.getByRole("img", { name: "Total spending: 71%" })).toBeInTheDocument();
      expect(
        screen.getByText("No category budgets were in force in September 2026.")
      ).toBeInTheDocument();
    });

    it("shows the card and its month controls when only a total was ever set (AC6, AC7)", () => {
      // The page passes the total's month as the floor when no category budget exists.
      render(
        <BudgetProgressCard
          state={{ kind: "figures", rows: [], total: TOTAL }}
          month="2026-12"
          current="2026-12"
          earliest="2026-10"
        />
      );
      expect(screen.getByRole("img", { name: "Total spending: 71%" })).toBeInTheDocument();
      expect(screen.getByRole("link", { name: "Previous month: November 2026" })).toBeInTheDocument();
    });

    it("names the monthly period for the total beside yearly budgets (AC8)", () => {
      renderCard([row({ category: "Travel", period: "year", cap: 5000, actual: 1200 })], BOUNDS.current, TOTAL);
      expect(
        screen.getByText("Monthly budgets: December 2026. Yearly budgets: 2026.")
      ).toBeInTheDocument();
    });

    it("names the monthly period for the total alone (AC8)", () => {
      renderCard([], BOUNDS.current, TOTAL);
      expect(screen.getByText("Monthly budgets: December 2026.")).toBeInTheDocument();
    });
  });
});
