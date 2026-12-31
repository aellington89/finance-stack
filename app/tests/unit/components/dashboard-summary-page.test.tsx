import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";

import DashboardSummaryPage from "@/app/(app)/dashboard/page";
import { RANGE_COLORS } from "@/components/charts/range-colors";
import { getNetWorthAsOf, getNetWorthTimeSeries } from "@/lib/queries/dashboard";

// The queries reach the database, the header's tabs and filter need a router, and
// jsdom gives a chart no size.
vi.mock("@/lib/queries/dashboard", () => ({
  getNetWorthAsOf: vi.fn(),
  getNetWorthTimeSeries: vi.fn(),
}));
vi.mock("@/lib/queries/rebuild-balance", () => ({ ensureTodayBalances: vi.fn() }));
vi.mock("@/components/dashboard/page-header", () => ({ DashboardPageHeader: () => null }));
vi.mock("@/components/charts/net-worth-chart", () => ({ TimeSeriesChart: () => null }));

/**
 * A trend whose last point isn't the range's last day, as when every account
 * has closed: v_net_worth_daily has no row for a day on which none counts.
 */
beforeEach(() => {
  vi.mocked(getNetWorthTimeSeries).mockResolvedValue([
    { date: "2026-03-10", totalAssets: 300, totalLiabilities: -100, netWorth: 200 },
  ]);
  vi.mocked(getNetWorthAsOf).mockResolvedValue({
    date: "2026-03-20",
    totalAssets: 0,
    totalLiabilities: 0,
    netWorth: 0,
  });
});

const renderPage = async (params: Record<string, string>) =>
  render(await DashboardSummaryPage({ searchParams: Promise.resolve(params) }));

describe("Summary's headline (Issue #711)", () => {
  it("shows the range's last day, not the trend's last point", async () => {
    await renderPage({ dateFrom: "2026-03-01", dateTo: "2026-03-20" });

    expect(screen.getByTestId("kpi-net-worth")).toHaveTextContent(/^\$0\.00$/);
    expect(screen.getByText("As of Mar 20, 2026")).toBeInTheDocument();
    // The ratios beside it are that day's too: the trend's would be $3.00 and 66.67%.
    expect(screen.getAllByText("$0.00")).toHaveLength(3);
    expect(screen.getByText("0.00%")).toBeInTheDocument();
    expect(getNetWorthAsOf).toHaveBeenCalledWith("2026-03-20");
  });

  it("asks for today's figures when the range has no end date", async () => {
    await renderPage({ dateFrom: "2026-03-01" });

    expect(getNetWorthAsOf).toHaveBeenCalledWith(undefined);
  });
});

describe("Summary's gauges (Issue #712)", () => {
  // By name, so two labels swapped between gauges fail. The name doesn't show
  // which value a gauge points at: the next case does.
  it("shows each ratio in its own gauge", async () => {
    vi.mocked(getNetWorthAsOf).mockResolvedValue({
      date: "2026-03-20",
      totalAssets: 200,
      totalLiabilities: -140.79,
      netWorth: 59.21,
    });
    await renderPage({ dateFrom: "2026-03-01", dateTo: "2026-03-20" });

    for (const name of [
      "Assets per $ of Debt: $1.42",
      "% Owned Assets: 29.61%",
      "Equity per $ of Debt: $0.42",
    ]) {
      expect(screen.getByRole("img", { name })).toBeInTheDocument();
    }
  });

  // A label takes its color from the gauge's value, and each of these ratios is
  // green only in its own gauge.
  it("points each gauge at its own ratio", async () => {
    vi.mocked(getNetWorthAsOf).mockResolvedValue({
      date: "2026-03-20",
      totalAssets: 700,
      totalLiabilities: -400,
      netWorth: 300,
    });
    await renderPage({ dateFrom: "2026-03-01", dateTo: "2026-03-20" });

    for (const label of ["$1.75", "42.86%", "$0.75"]) {
      expect(screen.getByText(label)).toHaveAttribute("fill", RANGE_COLORS.green);
    }
  });
});
