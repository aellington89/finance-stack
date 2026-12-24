import { describe, it, expect } from "vitest";
import { render, screen, within } from "@testing-library/react";
import { CreditLinesCard } from "@/components/dashboard/credit-lines-card";
import { RANGE_COLORS } from "@/components/charts/range-colors";
import type { CreditLine } from "@/lib/queries/debt-metrics";

// Issue #598. All figures synthetic.

let nextId = 1;
const line = (over: Partial<CreditLine> = {}): CreditLine => ({
  accountId: nextId++,
  accountName: "Everyday Card",
  longTerm: false,
  owed: 1250,
  limit: 5000,
  ...over,
});

/** Each list's gauges, by accessible name, in the order the card shows them. */
const gaugesByList = () =>
  screen
    .getAllByRole("list")
    .map((list) =>
      within(list)
        .getAllByRole("img")
        .map((gauge) => gauge.querySelector("title")?.textContent)
    );

/** The color of the one gauge's reading, which follows the segment it is in. */
const readingColor = (container: HTMLElement) =>
  container.querySelector("svg text")?.getAttribute("fill");

/** The icon beside a figure's text, which only an over-limit one has. */
const iconBy = (text: string) => screen.getByText(text).parentElement?.querySelector(":scope > svg");

describe("CreditLinesCard", () => {
  it("shows an account's gauge, what it owes of its limit, and what is available", () => {
    const { container } = render(<CreditLinesCard lines={[line()]} />);

    expect(screen.getByText("Cards and lines")).toBeInTheDocument();
    const item = screen.getByRole("listitem");
    expect(within(item).getByRole("img", { name: "Everyday Card: 25%" })).toBeInTheDocument();
    expect(within(item).getByText("$1,250.00 of $5,000.00")).toBeInTheDocument();
    expect(within(item).getByText("$3,750.00 available")).toBeInTheDocument();
    expect(within(item).queryByText(/Over by/)).not.toBeInTheDocument();
    expect(readingColor(container)).toBe(RANGE_COLORS.blue);
  });

  it("lists long-term accounts after the others, under their own heading", () => {
    // The order summarizeUtilization() gives: by percent, both kinds together.
    render(
      <CreditLinesCard
        lines={[
          line({ accountName: "Home Equity Line", longTerm: true, owed: 45000, limit: 50000 }),
          line({ accountName: "Travel Card", owed: 4000 }),
          line({ accountName: "Second Line", longTerm: true, owed: 10000, limit: 20000 }),
          line({ accountName: "Everyday Card" }),
        ]}
      />
    );

    expect(gaugesByList()).toEqual([
      ["Travel Card: 80%", "Everyday Card: 25%"],
      ["Home Equity Line: 90%", "Second Line: 50%"],
    ]);
    const [current, longTerm] = screen.getAllByRole("list");
    const heading = screen.getByRole("heading", {
      level: 2,
      name: "Long-term, not counted in Credit utilization",
    });
    expect(current.compareDocumentPosition(heading)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(heading.compareDocumentPosition(longTerm)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it("has no long-term heading without a long-term account", () => {
    render(<CreditLinesCard lines={[line()]} />);
    expect(gaugesByList()).toEqual([["Everyday Card: 25%"]]);
    expect(screen.queryByRole("heading")).not.toBeInTheDocument();
  });

  // The Credit utilization card isn't there to name: it needs a current account.
  it("shows only the long-term list when every limit is a long-term one", () => {
    render(<CreditLinesCard lines={[line({ longTerm: true })]} />);
    expect(gaugesByList()).toEqual([["Everyday Card: 25%"]]);
    expect(screen.getByRole("heading", { level: 2, name: "Long-term" })).toBeInTheDocument();
  });

  it("isn't over at exactly the limit", () => {
    const { container } = render(<CreditLinesCard lines={[line({ owed: 5000 })]} />);
    expect(screen.getByRole("img", { name: "Everyday Card: 100%" })).toBeInTheDocument();
    expect(iconBy("$0.00 available")).toBeNull();
    expect(screen.queryByText(/Over by/)).not.toBeInTheDocument();
    expect(readingColor(container)).toBe(RANGE_COLORS.blue);
  });

  it("says a cent over the limit is over, with nothing available", () => {
    const { container } = render(<CreditLinesCard lines={[line({ owed: 5000.01 })]} />);
    expect(screen.getByRole("img", { name: "Everyday Card: 101%" })).toBeInTheDocument();
    expect(iconBy("Over by $0.01")).toHaveAttribute("aria-hidden", "true");
    expect(screen.queryByText(/available/)).not.toBeInTheDocument();
    expect(readingColor(container)).toBe(RANGE_COLORS.red);
  });

  it("keeps the real percent past the end of the gauge", () => {
    const { container } = render(<CreditLinesCard lines={[line({ owed: 10600 })]} />);
    expect(screen.getByRole("img", { name: "Everyday Card: 212%" })).toBeInTheDocument();
    expect(screen.getByText("Over by $5,600.00")).toBeInTheDocument();
    expect(readingColor(container)).toBe(RANGE_COLORS.red);
  });

  // A card in credit owes nothing, so it reaches here the same way.
  it("reads 0%, with the whole limit available, when nothing is owed", () => {
    render(<CreditLinesCard lines={[line({ owed: 0 })]} />);
    expect(screen.getByRole("img", { name: "Everyday Card: 0%" })).toBeInTheDocument();
    expect(screen.getByText("$0.00 of $5,000.00")).toBeInTheDocument();
    expect(screen.getByText("$5,000.00 available")).toBeInTheDocument();
  });

  it("shows both of two accounts with the same name", () => {
    render(<CreditLinesCard lines={[line({ owed: 2000 }), line({ owed: 500 })]} />);
    expect(gaugesByList()).toEqual([["Everyday Card: 40%", "Everyday Card: 10%"]]);
  });

  it("renders nothing when no account has a limit", () => {
    const { container } = render(<CreditLinesCard lines={[]} />);
    expect(container).toBeEmptyDOMElement();
  });
});
