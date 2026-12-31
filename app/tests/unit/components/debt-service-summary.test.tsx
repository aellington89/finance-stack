import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { DebtServiceSummary } from "@/components/dashboard/debt-service-summary";
import type { DebtServiceData } from "@/lib/queries/liabilities-drilldown";

// Sign convention: payments positive, interestAccrued negative, and
// principalPaid = totalPayments + interestAccrued.
const data: DebtServiceData = {
  totalPayments: 1000,
  interestAccrued: -250,
  principalPaid: 750,
  categories: [
    {
      categoryId: 5,
      categoryName: "Current Liability",
      totalPayments: 1000,
      interestAccrued: -250,
      principalPaid: 750,
      accountTypes: [
        {
          accountTypeId: 15,
          accountTypeName: "Credit Card",
          totalPayments: 1000,
          interestAccrued: -250,
          principalPaid: 750,
          accounts: [
            {
              accountId: 42,
              accountName: "Visa ...1234",
              totalPayments: 1000,
              interestAccrued: -250,
              principalPaid: 750,
            },
          ],
        },
      ],
    },
  ],
};

beforeEach(() => {
  vi.stubGlobal("scrollBy", vi.fn());
});

describe("DebtServiceSummary", () => {
  it("shows interest as a positive cost rather than the negative it is stored as", () => {
    render(<DebtServiceSummary data={data} />);

    expect(screen.getByText("Interest Accrued")).toBeInTheDocument();
    // -250 is displayed as $250.00, never as -$250.00.
    expect(screen.queryByText("-$250.00")).not.toBeInTheDocument();
    expect(screen.getAllByText("$250.00").length).toBeGreaterThan(0);
  });

  it("renders the three summary tiles", () => {
    render(<DebtServiceSummary data={data} />);

    for (const label of [
      "Total Payments",
      "Interest Accrued",
      "Principal Paid (estimated)",
    ]) {
      expect(screen.getByText(label)).toBeInTheDocument();
    }
  });

  it("expresses interest and principal as a share of payments", () => {
    render(<DebtServiceSummary data={data} />);

    // 250/1000 and 750/1000.
    expect(screen.getAllByText("25.0%").length).toBeGreaterThan(0);
    expect(screen.getAllByText("75.0%").length).toBeGreaterThan(0);
  });

  // Each level has a second child, so every row has its own figures, and a share
  // worked out from another row's fails. Visa's 120.54 of 1200 is 10.045%, which
  // would read 10.1% if it were rounded to two decimals on the way (Issue #712).
  it("shows each row's own shares at every level, rounded once", async () => {
    const user = userEvent.setup();
    const figures = (totalPayments: number, interestAccrued: number, principalPaid: number) => ({
      totalPayments,
      interestAccrued,
      principalPaid,
    });
    render(
      <DebtServiceSummary
        data={{
          ...figures(4000, -770.54, 3229.46),
          categories: [
            {
              categoryId: 5,
              categoryName: "Current Liability",
              ...figures(3000, -720.54, 2279.46),
              accountTypes: [
                {
                  accountTypeId: 15,
                  accountTypeName: "Credit Card",
                  ...figures(2000, -320.54, 1679.46),
                  accounts: [
                    { accountId: 42, accountName: "Visa ...1234", ...figures(1200, -120.54, 1079.46) },
                    { accountId: 43, accountName: "Amex ...5678", ...figures(800, -200, 600) },
                  ],
                },
                {
                  accountTypeId: 16,
                  accountTypeName: "Line of Credit",
                  ...figures(1000, -400, 600),
                  accounts: [],
                },
              ],
            },
            {
              categoryId: 6,
              categoryName: "Long-Term Liability",
              ...figures(1000, -50, 950),
              accountTypes: [],
            },
          ],
        }}
      />
    );
    await user.click(screen.getByTestId("row-cat:5"));
    await user.click(screen.getByTestId("row-type:5:15"));

    const [, ...rows] = screen.getAllByRole("row");
    expect(
      rows.map((row) => within(row).getAllByRole("cell").map((cell) => cell.textContent))
    ).toEqual([
      ["Current Liability", "$3,000.00", "$720.54", "24.0%", "$2,279.46", "76.0%"],
      ["Credit Card", "$2,000.00", "$320.54", "16.0%", "$1,679.46", "84.0%"],
      ["Visa ...1234", "$1,200.00", "$120.54", "10.0%", "$1,079.46", "90.0%"],
      ["Amex ...5678", "$800.00", "$200.00", "25.0%", "$600.00", "75.0%"],
      ["Line of Credit", "$1,000.00", "$400.00", "40.0%", "$600.00", "60.0%"],
      ["Long-Term Liability", "$1,000.00", "$50.00", "5.0%", "$950.00", "95.0%"],
      ["Total", "$4,000.00", "$770.54", "19.3%", "$3,229.46", "80.7%"],
    ]);
  });

  // Interest can accrue in a period with no payments at all, so there's nothing
  // to take a share of, and it must not render as NaN%.
  it("renders an em-dash rather than NaN when there were no payments", () => {
    render(
      <DebtServiceSummary
        data={{
          totalPayments: 0,
          interestAccrued: -100,
          principalPaid: -100,
          categories: [
            {
              categoryId: 5,
              categoryName: "Current Liability",
              totalPayments: 0,
              interestAccrued: -100,
              principalPaid: -100,
              accountTypes: [],
            },
          ],
        }}
      />
    );

    expect(screen.queryByText(/NaN/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Infinity/)).not.toBeInTheDocument();
    expect(screen.getAllByText("—").length).toBeGreaterThan(0);
  });

  it("renders the empty state when there is no activity at all", () => {
    render(
      <DebtServiceSummary
        data={{
          totalPayments: 0,
          interestAccrued: 0,
          principalPaid: 0,
          categories: [],
        }}
      />
    );

    expect(
      screen.getByText("No payment or interest activity in the selected range.")
    ).toBeInTheDocument();
    expect(screen.queryByText("Total Payments")).not.toBeInTheDocument();
  });

  it("drills from category to account type to account", async () => {
    const user = userEvent.setup();
    render(<DebtServiceSummary data={data} />);

    expect(screen.queryByText("Credit Card")).not.toBeInTheDocument();
    await user.click(screen.getByTestId("row-cat:5"));
    expect(screen.getByText("Credit Card")).toBeInTheDocument();

    await user.click(screen.getByTestId("row-type:5:15"));
    expect(screen.getByText("Visa ...1234")).toBeInTheDocument();
  });

  it("keeps a totals footer alongside the category rows", () => {
    render(<DebtServiceSummary data={data} />);
    const footerTotal = screen.getByText("Total").closest("tr")!;
    expect(within(footerTotal).getByText("$1,000.00")).toBeInTheDocument();
  });

  it("expands and collapses from the keyboard, reporting the state", async () => {
    const user = userEvent.setup();
    render(<DebtServiceSummary data={data} />);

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
});
