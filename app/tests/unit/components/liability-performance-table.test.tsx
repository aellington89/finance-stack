import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { LiabilityPerformanceTable } from "@/components/dashboard/liability-performance-table";
import type { DebtCost } from "@/lib/queries/debt-cost";
import type { LiabilityPerformanceData } from "@/lib/queries/liabilities-drilldown";

const data: LiabilityPerformanceData = {
  totalCurrentValue: -5000,
  totalStartValue: -6000,
  totalChange: 1000,
  totalPercentChange: 16.67,
  categories: [
    {
      categoryId: 5,
      categoryName: "Current Liability",
      currentValue: -5000,
      startValue: -6000,
      change: 1000,
      percentChange: 16.67,
      percentOfTotal: 100,
      accountTypes: [
        {
          accountTypeId: 15,
          accountTypeName: "Credit Card",
          currentValue: -5000,
          startValue: -6000,
          change: 1000,
          // Opened mid-period: the query cannot express a percent change.
          percentChange: null,
          percentOfParent: 100,
          percentOfTotal: 100,
          accounts: [
            {
              accountId: 42,
              accountName: "Visa ...1234",
              currentValue: -5000,
              startValue: -6000,
              change: 1000,
              percentChange: 16.67,
              percentOfParent: 100,
              percentOfTotal: 100,
            },
          ],
        },
      ],
    },
  ],
};

/** Opens the fixture's one category and type, so its account row shows. */
const openAccounts = async () => {
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Current Liability" }));
  await user.click(screen.getByRole("button", { name: "Credit Card" }));
};

beforeEach(() => {
  // The row-anchoring useLayoutEffect calls this after every toggle; jsdom has
  // no layout, so getBoundingClientRect is all zeros and the delta is 0.
  vi.stubGlobal("scrollBy", vi.fn());
});

describe("LiabilityPerformanceTable", () => {
  it("renders one collapsed row per category", () => {
    render(<LiabilityPerformanceTable data={data} />);

    expect(screen.getByText("Liability Performance")).toBeInTheDocument();
    expect(screen.getByText("Current Liability")).toBeInTheDocument();
    // Account types stay hidden until the category is opened.
    expect(screen.queryByText("Credit Card")).not.toBeInTheDocument();
    expect(screen.queryByText(/^Expand a category/)).not.toBeInTheDocument();
  });

  it("expands a category on click and collapses it again", async () => {
    const user = userEvent.setup();
    render(<LiabilityPerformanceTable data={data} />);

    await user.click(screen.getByTestId("row-cat:5"));
    expect(screen.getByText("Credit Card")).toBeInTheDocument();

    await user.click(screen.getByTestId("row-cat:5"));
    expect(screen.queryByText("Credit Card")).not.toBeInTheDocument();
  });

  it("drills through account type to account", async () => {
    const user = userEvent.setup();
    render(<LiabilityPerformanceTable data={data} />);

    await user.click(screen.getByTestId("row-cat:5"));
    expect(screen.queryByText("Visa ...1234")).not.toBeInTheDocument();

    await user.click(screen.getByTestId("row-type:5:15"));
    expect(screen.getByText("Visa ...1234")).toBeInTheDocument();
    expect(screen.queryByText(/APR|effective/)).not.toBeInTheDocument();
  });

  // The reason formatPercentChange exists: a null must not read as 0.00%.
  it("renders an em-dash for a null percent change", async () => {
    const user = userEvent.setup();
    render(<LiabilityPerformanceTable data={data} />);
    await user.click(screen.getByTestId("row-cat:5"));

    // Columns are Name | Balance | Change | % Change | % of Total. Assert on
    // the % Change cell specifically: a whole-row match would also see the
    // "100.00%" in % of Total, which contains "0.00%" as a substring.
    const cells = screen.getByTestId("row-type:5:15").querySelectorAll("td");
    expect(cells[3]).toHaveTextContent("—");
    expect(cells[3].textContent).not.toContain("%");
    // And no trend icon: there is no direction to show.
    expect(cells[3].querySelector("svg")).toBeNull();
  });

  it("colours a paydown as a gain and shows the signed change", () => {
    render(<LiabilityPerformanceTable data={data} />);

    const catRow = screen.getByTestId("row-cat:5");
    const change = within(catRow).getByText("+$1,000.00");
    expect(change).toHaveClass("text-green-600");
    expect(change.querySelector("svg.lucide-trending-up")).toBeInTheDocument();
  });

  it("expands and collapses from the keyboard, reporting the state", async () => {
    const user = userEvent.setup();
    render(<LiabilityPerformanceTable data={data} />);

    // Tab rather than .focus(): being reachable by Tab is the point.
    await user.tab();
    const toggle = screen.getByRole("button", {
      name: "Current Liability",
      expanded: false,
    });
    expect(toggle).toHaveFocus();

    await user.keyboard("{Enter}");
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("Credit Card")).toBeInTheDocument();

    await user.keyboard(" ");
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("Credit Card")).not.toBeInTheDocument();
  });

  it("renders each row only once across repeated renders in one file", () => {
    // Guards the explicit afterEach(cleanup) in tests/jsdom/vitest-setup.ts:
    // without it the previous test's tree is still mounted here and this
    // getByTestId throws on multiple matches.
    render(<LiabilityPerformanceTable data={data} />);
    expect(screen.getByTestId("row-cat:5")).toBeInTheDocument();
  });
});

// Issue #417: an account on an active balance-transfer promo carries a badge
// naming the rate and its end date, in text, with the icon hidden.
describe("LiabilityPerformanceTable — promo badge", () => {
  const withPromo = (apr: number): LiabilityPerformanceData => {
    const copy = structuredClone(data);
    copy.categories[0].accountTypes[0].accounts[0].activePromo = {
      apr,
      endDate: "2027-03-14",
    };
    return copy;
  };

  it("badges a promotional account with its rate and end date", async () => {
    render(<LiabilityPerformanceTable data={withPromo(0)} />);
    await openAccounts();

    const row = screen.getByTestId("row-acc:42");
    expect(within(row).getByText("Visa ...1234")).toBeInTheDocument();
    expect(row).toHaveTextContent("0% until Mar 14, 2027");
    expect(row.querySelector("svg.lucide-badge-percent")).toHaveAttribute("aria-hidden", "true");
  });

  it("shows a non-zero promo rate as stated", async () => {
    render(<LiabilityPerformanceTable data={withPromo(3.99)} />);
    await openAccounts();
    expect(screen.getByTestId("row-acc:42")).toHaveTextContent("3.99% until Mar 14, 2027");
  });

  it("shows no badge on an account without a promo", async () => {
    render(<LiabilityPerformanceTable data={data} />);
    await openAccounts();
    expect(screen.getByTestId("row-acc:42")).not.toHaveTextContent("until");
  });
});

// Issue #598: the rate someone recorded, and the one the interest charged implies.
describe("LiabilityPerformanceTable — APR line", () => {
  const NOTE =
    "Expand a category, then an account type, to see each account's APR: the rate you recorded, and the effective rate, which is the interest charged in this range as a yearly rate on the average balance.";

  const aprs = (
    statedApr: number | null,
    effectiveApr: number | null,
    accountId = 42
  ): DebtCost["accounts"] => [{ accountId, statedApr, effectiveApr }];

  const nameCell = () => screen.getByTestId("row-acc:42").querySelectorAll("td")[0];

  it.each([
    ["both rates", 21.99, 20.1449, "21.99% APR · 20.14% effective"],
    ["only the stated one", 21.99, null, "21.99% APR"],
    ["only the effective one", null, 20.1449, "20.14% effective"],
    // As entered, and zero is a rate. The one worked out always has two decimals.
    ["a stated zero and a whole effective one", 0, 5, "0% APR · 5.00% effective"],
    ["a stated rate with three decimals", 29.999, null, "29.999% APR"],
  ])("shows %s under the account's name", async (_, stated, effective, line) => {
    render(<LiabilityPerformanceTable data={data} aprs={aprs(stated, effective)} />);
    await openAccounts();

    expect(nameCell()).toHaveTextContent(`Visa ...1234${line}`, { normalizeWhitespace: true });
    // The whole line, so half of a missing rate can't be left beside it.
    // It wraps, though the table's cells don't, or it would widen the page.
    expect(within(nameCell()).getByText(line)).toHaveClass("whitespace-normal");
    expect(screen.getByText(NOTE)).toBeInTheDocument();
  });

  it("shows no line and no note for an account with neither rate", async () => {
    render(<LiabilityPerformanceTable data={data} aprs={aprs(null, null)} />);
    await openAccounts();

    expect(nameCell().textContent).toBe("Visa ...1234");
    expect(screen.queryByText(NOTE)).not.toBeInTheDocument();
  });

  it("keeps the promo badge beside the name", async () => {
    const promo = structuredClone(data);
    promo.categories[0].accountTypes[0].accounts[0].activePromo = {
      apr: 3.99,
      endDate: "2027-03-14",
    };
    render(<LiabilityPerformanceTable data={promo} aprs={aprs(21.99, null)} />);
    await openAccounts();

    const badge = within(nameCell()).getByText(/until Mar 14, 2027/);
    expect(badge).toHaveTextContent("3.99% until Mar 14, 2027");
    expect(badge.parentElement).toHaveTextContent(/^Visa \.\.\.1234/);
    expect(badge.parentElement).not.toHaveTextContent("APR");
    expect(within(nameCell()).getByText("21.99% APR")).toBeInTheDocument();
  });

  it("says where to look while the rows are collapsed, and adds nothing to the other rows", async () => {
    render(<LiabilityPerformanceTable data={data} aprs={aprs(21.99, 20.1449)} />);
    expect(screen.getByText(NOTE)).toBeInTheDocument();
    expect(screen.queryByText(/% APR/)).not.toBeInTheDocument();

    await openAccounts();
    expect(screen.getAllByText(/% APR/)).toHaveLength(1);
    for (const row of ["row-cat:5", "row-type:5:15"]) {
      expect(screen.getByTestId(row)).not.toHaveTextContent("APR");
    }
  });

  // An account given a closed date in advance can have terms and no row (#641).
  it("shows no note when the only rate belongs to an account the table doesn't list", () => {
    render(<LiabilityPerformanceTable data={data} aprs={aprs(21.99, 20.1449, 43)} />);
    expect(screen.queryByText(NOTE)).not.toBeInTheDocument();
  });
});
