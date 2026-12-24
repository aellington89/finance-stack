import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import { DebtCostCards } from "@/components/dashboard/debt-cost-cards";
import type { DebtCostSummary } from "@/lib/queries/debt-metrics";

const cost = (over: Partial<DebtCostSummary> = {}): DebtCostSummary => ({
  weightedApr: 17.2296,
  coveredDebt: 12400,
  totalDebt: 15000,
  monthlyInterest: 178.04,
  bands: [],
  ...over,
});

/** The card with this title, so a figure under the wrong title fails. */
const card = (title: string) =>
  screen.getByText(title).closest<HTMLElement>('[data-slot="card"]');

describe("DebtCostCards", () => {
  it("shows the weighted APR with the debt it covers, and a month's interest", () => {
    render(<DebtCostCards cost={cost()} />);

    expect(card("Weighted APR")).toHaveTextContent(
      /^Weighted APR17\.23%Covers \$12,400\.00 of \$15,000\.00$/
    );
    expect(card("Monthly interest")).toHaveTextContent(
      /^Monthly interest\$178\.04Estimated, at APR ÷ 12$/
    );
  });

  it("shows a dash when no debt has an APR, and still says what is covered", () => {
    render(
      <DebtCostCards
        cost={cost({
          weightedApr: null,
          coveredDebt: 0,
          totalDebt: 5000,
          monthlyInterest: null,
        })}
      />
    );

    expect(card("Weighted APR")).toHaveTextContent(
      /^Weighted APR—Covers \$0\.00 of \$5,000\.00$/
    );
    expect(card("Monthly interest")).toHaveTextContent(
      /^Monthly interest—Estimated, at APR ÷ 12$/
    );
  });

  it("shows zeros, not dashes, when all the debt is at 0%", () => {
    render(<DebtCostCards cost={cost({ weightedApr: 0, monthlyInterest: 0 })} />);

    expect(card("Weighted APR")).toHaveTextContent("0.00%");
    expect(card("Monthly interest")).toHaveTextContent("$0.00");
    expect(screen.queryByText("—")).not.toBeInTheDocument();
  });

  it("renders nothing when no debt cost applies", () => {
    const { container } = render(<DebtCostCards cost={null} />);
    expect(container).toBeEmptyDOMElement();
  });

  // Not the first KPI row's grid: a five-figure amount at text-5xl fits a third
  // of the page at 1280px, but not at 1024px, nor half of it at 768px.
  it("stacks the cards below the xl breakpoint", () => {
    const { container } = render(<DebtCostCards cost={cost()} />);
    expect(container.firstElementChild).toHaveClass("grid-cols-1", "xl:grid-cols-3");
    expect(container.firstElementChild?.className).not.toMatch(/\b(sm|md|lg):grid-cols-/);
  });
});
