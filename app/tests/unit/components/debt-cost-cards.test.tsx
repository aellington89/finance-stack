import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import { DebtCostCards } from "@/components/dashboard/debt-cost-cards";
import type { CreditUtilization, DebtCostSummary } from "@/lib/queries/debt-metrics";

const cost = (over: Partial<DebtCostSummary> = {}): DebtCostSummary => ({
  weightedApr: 17.2296,
  coveredDebt: 12400,
  totalDebt: 15000,
  monthlyInterest: 178.04,
  bands: [],
  ...over,
});

const utilization = (
  overall: CreditUtilization["overall"] = { owed: 4200, limit: 10000, available: 5800 }
): CreditUtilization => ({ overall, lines: [] });

const UTILIZATION = "Credit utilization (current liabilities)";

/** The card with this title, so a figure under the wrong title fails. */
const card = (title: string) =>
  screen.getByText(title).closest<HTMLElement>('[data-slot="card"]');

/** A card's figure's own color, "" when it has none. toHaveStyle can't compare a var(). */
const figureColor = (figure: string) => screen.getByText(figure).style.color;

describe("DebtCostCards", () => {
  it("shows the weighted APR with the debt it covers, and a month's interest", () => {
    render(<DebtCostCards cost={cost()} utilization={null} />);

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
        utilization={null}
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
    render(
      <DebtCostCards cost={cost({ weightedApr: 0, monthlyInterest: 0 })} utilization={null} />
    );

    expect(card("Weighted APR")).toHaveTextContent("0.00%");
    expect(card("Monthly interest")).toHaveTextContent("$0.00");
    expect(screen.queryByText("—")).not.toBeInTheDocument();
  });

  it("shows the share of the credit limits in use, and what is available", () => {
    render(<DebtCostCards cost={cost()} utilization={utilization()} />);

    expect(card(UTILIZATION)).toHaveTextContent(
      /^Credit utilization \(current liabilities\)42%\$5,800\.00 available$/
    );
    expect(card("Weighted APR")).toBeInTheDocument();
    expect(card("Monthly interest")).toBeInTheDocument();
  });

  // $5,250 of $5,000 on one card and $750 of $5,000 on another: the limits less
  // the debt is $4,000, but the second card still has $4,250.
  it("doesn't take one account's excess off what another has available", () => {
    render(
      <DebtCostCards
        cost={null}
        utilization={utilization({ owed: 6000, limit: 10000, available: 4250 })}
      />
    );
    expect(card(UTILIZATION)).toHaveTextContent(/60%\$4,250\.00 available$/);
  });

  it("says how far over the summed limits the debt is, not what one account has left", () => {
    render(
      <DebtCostCards
        cost={null}
        utilization={utilization({ owed: 10250, limit: 10000, available: 300 })}
      />
    );
    expect(card(UTILIZATION)).toHaveTextContent(/103%Over by \$250\.00$/);
  });

  it("isn't over at exactly the summed limits", () => {
    render(
      <DebtCostCards
        cost={null}
        utilization={utilization({ owed: 10000, limit: 10000, available: 0 })}
      />
    );
    expect(card(UTILIZATION)).toHaveTextContent(/100%\$0\.00 available$/);
  });

  // Issue #657: the colors a Cards and lines gauge has at the same percents.
  it.each([
    ["0%", 40, "var(--utilization-none)"],
    ["9%", 950, "var(--utilization-low)"],
    ["10%", 1000, "var(--utilization-moderate)"],
    ["30%", 3000, "var(--utilization-elevated)"],
    ["50%", 5000, "var(--utilization-high)"],
    ["103%", 10250, "var(--utilization-high)"],
  ])("colors a utilization of %s, and no other figure", (label, owed, color) => {
    render(
      <DebtCostCards
        cost={cost()}
        utilization={utilization({ owed, limit: 10000, available: 0 })}
      />
    );
    expect(figureColor(label)).toBe(color);
    expect(figureColor("17.23%")).toBe("");
    expect(figureColor("$178.04")).toBe("");
  });

  it("shows no utilization with only APRs, and no debt cost with only limits", () => {
    const { rerender } = render(<DebtCostCards cost={cost()} utilization={null} />);
    expect(screen.getByText("Weighted APR")).toBeInTheDocument();
    expect(screen.queryByText(UTILIZATION)).not.toBeInTheDocument();

    rerender(<DebtCostCards cost={null} utilization={utilization()} />);
    expect(screen.getByText(UTILIZATION)).toBeInTheDocument();
    expect(screen.queryByText("Weighted APR")).not.toBeInTheDocument();
    expect(screen.queryByText("Monthly interest")).not.toBeInTheDocument();
  });

  it("shows no utilization card when only long-term accounts have a limit", () => {
    render(<DebtCostCards cost={cost()} utilization={utilization(null)} />);
    expect(screen.getByText("Weighted APR")).toBeInTheDocument();
    expect(screen.queryByText(UTILIZATION)).not.toBeInTheDocument();
  });

  it.each([
    ["no limits", null],
    ["only long-term limits", utilization(null)],
  ])("renders nothing with no debt cost and %s", (_, none) => {
    const { container } = render(<DebtCostCards cost={null} utilization={none} />);
    expect(container).toBeEmptyDOMElement();
  });

  // Not the first KPI row's grid: a five-figure amount at text-5xl fits a third
  // of the page at 1280px, but not at 1024px, nor half of it at 768px.
  it("stacks the cards below the xl breakpoint", () => {
    const { container } = render(<DebtCostCards cost={cost()} utilization={null} />);
    expect(container.firstElementChild).toHaveClass("grid-cols-1", "xl:grid-cols-3");
    expect(container.firstElementChild?.className).not.toMatch(/\b(sm|md|lg):grid-cols-/);
  });
});
