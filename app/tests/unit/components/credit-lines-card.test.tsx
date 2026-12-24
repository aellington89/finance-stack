import { describe, it, expect } from "vitest";
import { render, screen, within } from "@testing-library/react";
import { CreditLinesCard } from "@/components/dashboard/credit-lines-card";
import type { CreditLine } from "@/lib/queries/debt-metrics";

// Issue #598, with the bands of Issue #657. All figures synthetic.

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

/** The color of the one gauge's reading, which follows the band it is in. */
const readingColor = (container: HTMLElement) =>
  container.querySelector("svg text")?.getAttribute("fill");

/** The one gauge's paths: its track, a segment per band, then its pointer. */
const gaugePaths = (container: HTMLElement) => [
  ...container.querySelectorAll('svg[role="img"] path'),
];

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
    expect(readingColor(container)).toBe("var(--utilization-moderate)");
  });

  // GaugeBadge counts a segment's upper bound as inside it, so 10% would take
  // the color below without the label's own.
  it.each([
    ["exactly 10%", 500, "10%", "var(--utilization-moderate)"],
    ["just under 10%", 475, "9%", "var(--utilization-low)"],
  ])("colors %s by the percent it shows", (_, owed, label, color) => {
    const { container } = render(<CreditLinesCard lines={[line({ owed })]} />);
    expect(screen.getByRole("img", { name: `Everyday Card: ${label}` })).toBeInTheDocument();
    expect(readingColor(container)).toBe(color);
  });

  it("draws the bands along an arc that ends at the limit", () => {
    const { container } = render(<CreditLinesCard lines={[line()]} />);
    const strokes = gaugePaths(container).map((path) => path.getAttribute("stroke"));
    expect(strokes.slice(1, -1)).toEqual([
      "var(--utilization-none)",
      "var(--utilization-low)",
      "var(--utilization-moderate)",
      "var(--utilization-elevated)",
      "var(--utilization-high)",
    ]);
    expect(container.querySelector("desc")).toHaveTextContent("Gauge on a scale from 0 to 100.");
  });

  it("holds the pointer at the end of the arc past the limit", () => {
    const pointer = (owed: number) => {
      const { container, unmount } = render(<CreditLinesCard lines={[line({ owed })]} />);
      const d = gaugePaths(container).at(-1)?.getAttribute("d");
      unmount();
      return d;
    };
    const atLimit = pointer(5000);
    expect(atLimit).toMatch(/^M /);
    expect(pointer(10600)).toBe(atLimit);
    expect(pointer(4000)).not.toBe(atLimit);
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
    const { container } = render(<CreditLinesCard lines={[line({ longTerm: true })]} />);
    expect(gaugesByList()).toEqual([["Everyday Card: 25%"]]);
    expect(readingColor(container)).toBe("var(--utilization-moderate)");
    expect(screen.getByRole("heading", { level: 2, name: "Long-term" })).toBeInTheDocument();
  });

  it("isn't over at exactly the limit", () => {
    const { container } = render(<CreditLinesCard lines={[line({ owed: 5000 })]} />);
    expect(screen.getByRole("img", { name: "Everyday Card: 100%" })).toBeInTheDocument();
    expect(iconBy("$0.00 available")).toBeNull();
    expect(screen.queryByText(/Over by/)).not.toBeInTheDocument();
    expect(readingColor(container)).toBe("var(--utilization-high)");
  });

  it("says a cent over the limit is over, with nothing available", () => {
    const { container } = render(<CreditLinesCard lines={[line({ owed: 5000.01 })]} />);
    expect(screen.getByRole("img", { name: "Everyday Card: 101%" })).toBeInTheDocument();
    expect(iconBy("Over by $0.01")).toHaveAttribute("aria-hidden", "true");
    expect(screen.queryByText(/available/)).not.toBeInTheDocument();
    expect(readingColor(container)).toBe("var(--utilization-high)");
  });

  it("keeps the real percent past the end of the gauge", () => {
    const { container } = render(<CreditLinesCard lines={[line({ owed: 10600 })]} />);
    expect(screen.getByRole("img", { name: "Everyday Card: 212%" })).toBeInTheDocument();
    expect(screen.getByText("Over by $5,600.00")).toBeInTheDocument();
    expect(readingColor(container)).toBe("var(--utilization-high)");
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
