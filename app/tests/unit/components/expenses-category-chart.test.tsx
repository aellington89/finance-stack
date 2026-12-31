import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import { ExpensesCategoryChart } from "@/components/charts/expenses-category-chart";

// The legend's percents (Issue #712). The donut itself needs a measured box,
// which jsdom doesn't give it; chart-accessible-names.test.tsx covers its name.

// A legend row is its swatch, the category's name, then its percent.
const percentOf = (category: string) =>
  screen.getByText(category).nextElementSibling?.textContent;

describe("ExpensesCategoryChart legend", () => {
  it("shows each category's share of all of them, to two decimals", () => {
    render(
      <ExpensesCategoryChart
        data={[
          { category: "Housing", total: 1_500 },
          { category: "Food", total: 600 },
          { category: "Travel", total: 300 },
          { category: "Gifts", total: 100 },
        ]}
      />
    );

    expect(percentOf("Housing")).toBe("60.00%");
    expect(percentOf("Food")).toBe("24.00%");
    expect(percentOf("Travel")).toBe("12.00%");
    expect(percentOf("Gifts")).toBe("4.00%");
  });

  it("gives Other the share of every category past the ten largest", () => {
    const top = Array.from({ length: 10 }, (_, i) => ({
      category: `Top ${i + 1}`,
      total: 100 - i,
    }));
    render(
      <ExpensesCategoryChart
        data={[
          ...top,
          { category: "Eleventh", total: 30 },
          { category: "Twelfth", total: 15 },
        ]}
      />
    );

    // 100 + 99 + … + 91 = 955, and 1,000 with the two grouped ones.
    expect(percentOf("Top 1")).toBe("10.00%");
    expect(percentOf("Top 10")).toBe("9.10%");
    expect(percentOf("Other")).toBe("4.50%");
    expect(screen.queryByText("Eleventh")).not.toBeInTheDocument();
  });

  it("shows 0.00% when the categories add up to nothing", () => {
    render(<ExpensesCategoryChart data={[{ category: "Housing", total: 0 }]} />);

    expect(percentOf("Housing")).toBe("0.00%");
  });
});
