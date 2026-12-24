import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import { DebtMixBreakdown } from "@/components/dashboard/debt-mix-breakdown";
import type { AprBandKey, DebtCostSummary } from "@/lib/queries/debt-metrics";
import type { LiabilityAllocationData } from "@/lib/queries/liabilities-drilldown";

/** One category holding `count` account types, each -1000 and an even share. */
const withTypes = (count: number): LiabilityAllocationData => ({
  totalLiabilities: -1000 * count,
  currentLiabilities: 0,
  nonCurrentLiabilities: 0,
  asOf: "2026-05-02",
  byCategory: [
    {
      categoryId: 5,
      categoryName: "Current Liability",
      value: -1000 * count,
      percentOfTotal: 100,
      children: Array.from({ length: count }, (_, i) => ({
        accountTypeId: 10 + i,
        accountTypeName: `Type ${i + 1}`,
        value: -1000,
        percentOfParent: 100 / count,
        percentOfTotal: 100 / count,
      })),
    },
  ],
});

describe("DebtMixBreakdown", () => {
  it("renders a tile per account type with its name, amount and share", () => {
    render(<DebtMixBreakdown data={withTypes(2)} />);

    expect(screen.getByText("Debt Mix")).toBeInTheDocument();
    expect(screen.getByText("Type 1")).toBeInTheDocument();
    expect(screen.getByText("Type 2")).toBeInTheDocument();
    expect(screen.getAllByText("-$1,000.00")).toHaveLength(2);
    expect(screen.getAllByText("50.0%")).toHaveLength(2);
  });

  it("renders the empty state instead of a grid when nothing is outstanding", () => {
    render(
      <DebtMixBreakdown
        data={{
          totalLiabilities: 0,
          currentLiabilities: 0,
          nonCurrentLiabilities: 0,
          asOf: "2026-05-02",
          byCategory: [
            {
              categoryId: 5,
              categoryName: "Current Liability",
              value: 0,
              percentOfTotal: 0,
              // A zero-balance type is filtered out by the transform, which is
              // what leaves the tile list empty.
              children: [
                {
                  accountTypeId: 15,
                  accountTypeName: "Credit Card",
                  value: 0,
                  percentOfParent: 0,
                  percentOfTotal: 0,
                },
              ],
            },
          ],
        }}
      />
    );

    expect(screen.getByText("No outstanding liabilities.")).toBeInTheDocument();
    expect(screen.queryByRole("img")).not.toBeInTheDocument();
  });

  it("renders the total liabilities figure", () => {
    render(<DebtMixBreakdown data={withTypes(3)} />);
    expect(screen.getByText("-$3,000.00")).toBeInTheDocument();
  });

  // The grid class is a static-string switch because Tailwind cannot purge a
  // dynamic class name — so each arm is a real branch worth pinning.
  it.each([
    [1, "grid-cols-1"],
    [2, "grid-cols-2"],
    [3, "grid-cols-2 md:grid-cols-3"],
    [4, "grid-cols-2 md:grid-cols-4"],
    [6, "grid-cols-2 md:grid-cols-5"],
  ])("lays %i tiles out as %s", (count, expected) => {
    const { container } = render(<DebtMixBreakdown data={withTypes(count)} />);
    const grid = container.querySelector('[class*="grid gap-3"]');
    expect(grid?.className).toContain(expected);
  });

  it("labels the distribution bar and draws one segment per tile", () => {
    const { container } = render(<DebtMixBreakdown data={withTypes(2)} />);
    expect(
      screen.getByRole("img", { name: "Debt mix distribution" })
    ).toBeInTheDocument();
    expect(
      container.querySelectorAll('[data-testid^="debt-mix-bar-"]')
    ).toHaveLength(2);
  });
});

// Issue #417: the halves of a promo-split type render as their own tiles and
// bar segments, keyed apart, and an unsplit type keeps its old test id.
describe("DebtMixBreakdown — promo split", () => {
  const data: LiabilityAllocationData = {
    totalLiabilities: -4000,
    currentLiabilities: -4000,
    nonCurrentLiabilities: 0,
    asOf: "2026-05-02",
    byCategory: [
      {
        categoryId: 5,
        categoryName: "Current Liability",
        value: -4000,
        percentOfTotal: 100,
        children: [
          {
            accountTypeId: 15,
            accountTypeName: "Credit Card",
            value: -3000,
            percentOfParent: 75,
            percentOfTotal: 75,
            hasActivePromo: true,
            promoValue: -1000,
          },
          {
            accountTypeId: 16,
            accountTypeName: "Store Card",
            value: -1000,
            percentOfParent: 25,
            percentOfTotal: 25,
          },
        ],
      },
    ],
  };

  it("renders both halves by name, with their own test ids", () => {
    render(<DebtMixBreakdown data={data} />);

    expect(screen.getByTestId("debt-mix-tile-15-revolving")).toHaveTextContent(
      "Credit Card — revolving-$2,000.0050.0%"
    );
    expect(screen.getByTestId("debt-mix-tile-15-balance_transfer")).toHaveTextContent(
      "Credit Card — balance transfer-$1,000.0025.0%"
    );
    expect(screen.getByTestId("debt-mix-tile-16")).toHaveTextContent("Store Card");
    expect(screen.queryByTestId("debt-mix-tile-15")).not.toBeInTheDocument();
  });

  it("stripes the balance-transfer bar segment and names it in its title", () => {
    render(<DebtMixBreakdown data={data} />);

    const bt = screen.getByTestId("debt-mix-bar-15-balance_transfer");
    expect(bt.style.backgroundImage).toContain("repeating-linear-gradient");
    expect(bt).toHaveAttribute("title", "Credit Card — balance transfer: 25.0%");
    expect(screen.getByTestId("debt-mix-bar-15-revolving").style.backgroundImage).toBe("");
  });
});

// Issue #598: the debt by APR, under the type tiles.
describe("DebtMixBreakdown — by APR", () => {
  type Bands = DebtCostSummary["bands"];

  const ALL_BANDS: Bands = [
    { key: "zero", owed: 2600, percent: 26 },
    { key: "under_5", owed: 400, percent: 4 },
    { key: "5_to_10", owed: 3000, percent: 30 },
    { key: "10_to_20", owed: 1500, percent: 15 },
    { key: "20_and_over", owed: 2000, percent: 20 },
    { key: "not_set", owed: 500, percent: 5 },
  ];

  const tileIds = () =>
    screen.queryAllByTestId(/^apr-band-tile-/).map((el) => el.dataset.testid);
  const headings = () =>
    screen.queryAllByRole("heading", { level: 2 }).map((el) => el.textContent);

  it("shows the bands in the order given, under headings for both groups", () => {
    render(<DebtMixBreakdown data={withTypes(2)} bands={ALL_BANDS} />);

    expect(headings()).toEqual(["By type", "By APR"]);
    expect(tileIds()).toEqual(ALL_BANDS.map((b) => `apr-band-tile-${b.key}`));
  });

  it.each<[AprBandKey, string, string, string]>([
    ["zero", "0%", "-$2,600.0026.0%", "#84b9f3"],
    ["under_5", "Under 5%", "-$400.004.0%", "#5a9fe8"],
    ["5_to_10", "5% to 10%", "-$3,000.0030.0%", "#3583d6"],
    ["10_to_20", "10% to 20%", "-$1,500.0015.0%", "#1f68b8"],
    ["20_and_over", "20% and over", "-$2,000.0020.0%", "#1a4f91"],
    ["not_set", "Not set", "-$500.005.0%", "#8a8a8a"],
  ])("names, colors and signs the %s band", (key, label, figures, color) => {
    render(<DebtMixBreakdown data={withTypes(2)} bands={ALL_BANDS} />);

    const tile = screen.getByTestId(`apr-band-tile-${key}`);
    const bar = screen.getByTestId(`apr-band-bar-${key}`);
    expect(tile.textContent).toBe(`${label}${figures}`);
    expect(tile.querySelector("[aria-hidden]")).toHaveStyle({ backgroundColor: color });
    expect(bar).toHaveStyle({ backgroundColor: color });
  });

  it("draws a named bar and a total over only the bands it is given", () => {
    const bands: Bands = [
      { key: "zero", owed: 1000, percent: 40 },
      { key: "not_set", owed: 1500, percent: 60 },
    ];
    render(<DebtMixBreakdown data={withTypes(2)} bands={bands} />);

    expect(tileIds()).toEqual(["apr-band-tile-zero", "apr-band-tile-not_set"]);
    const bar = screen.getByRole("img", { name: "Debt by APR distribution" });
    expect([...bar.children].map((el) => el.getAttribute("title"))).toEqual([
      "0%: 40.0%",
      "Not set: 60.0%",
    ]);
    expect(screen.getByTestId("apr-band-bar-zero")).toHaveStyle({ width: "40%" });
    // The debt owed, which a card in credit makes larger than the type total.
    expect(screen.getByText(/^Total debt:/)).toHaveTextContent("Total debt: -$2,500.00");
    expect(screen.getByText(/^Total:/)).toHaveTextContent("Total: -$2,000.00");
  });

  // No bands: no stated APR is in force. Empty: one is, but nothing is owed,
  // as when the only card is in credit, which still gets a type tile.
  it.each<[string, Bands | undefined]>([
    ["no bands", undefined],
    ["empty bands", []],
  ])("stays as it was with %s", (_, bands) => {
    render(<DebtMixBreakdown data={withTypes(1)} bands={bands} />);

    expect(screen.getByTestId("debt-mix-tile-10")).toBeInTheDocument();
    expect(headings()).toEqual([]);
    expect(tileIds()).toEqual([]);
    expect(screen.getAllByRole("img")).toHaveLength(1);
    expect(screen.queryByText(/Total debt/)).not.toBeInTheDocument();
  });

  it("shows only the empty state when there are bands but no type tiles", () => {
    render(<DebtMixBreakdown data={withTypes(0)} bands={ALL_BANDS} />);

    expect(screen.getByText("No outstanding liabilities.")).toBeInTheDocument();
    expect(headings()).toEqual([]);
    expect(tileIds()).toEqual([]);
    expect(screen.queryByRole("img")).not.toBeInTheDocument();
  });

  // Not the type tiles' grid: four columns at 768px are too narrow for an amount.
  it.each([
    [1, ["grid-cols-1"]],
    [2, ["grid-cols-2"]],
    [3, ["grid-cols-2", "lg:grid-cols-3"]],
    [4, ["grid-cols-2", "lg:grid-cols-4"]],
    [5, ["grid-cols-2", "lg:grid-cols-3", "xl:grid-cols-5"]],
    [6, ["grid-cols-2", "lg:grid-cols-3"]],
  ])("lays %i bands out as %j", (count, expected) => {
    render(<DebtMixBreakdown data={withTypes(4)} bands={ALL_BANDS.slice(0, count)} />);

    const grid = screen.getByTestId("apr-band-tile-zero").parentElement!;
    const columns = [...grid.classList].filter((c) => c.includes("grid-cols-"));
    expect(columns).toEqual(expected);
  });
});
