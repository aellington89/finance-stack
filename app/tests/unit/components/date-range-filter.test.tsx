import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useRouter, useSearchParams } from "next/navigation";
import { DashboardDateRangeFilter } from "@/components/dashboard/date-range-filter";

const push = () =>
  vi.mocked(vi.mocked(useRouter).mock.results.at(-1)!.value.push);

const withParams = (qs: string) =>
  vi.mocked(useSearchParams).mockReturnValue(
    new URLSearchParams(qs) as unknown as ReturnType<typeof useSearchParams>
  );

// Opens the picker, types both ends over what's there, and presses its own
// Apply: Quick select has one too, before it, whose range depends on the clock.
async function applyRange(from: string, to: string) {
  const user = userEvent.setup();
  await user.click(screen.getByRole("button"));
  const [start, end] = await screen.findAllByPlaceholderText("YYYY-MM-DD");
  await user.clear(start);
  await user.type(start, from);
  await user.clear(end);
  await user.type(end, to);
  await user.click(screen.getAllByRole("button", { name: "Apply" }).at(-1)!);
}

async function clearRange() {
  const user = userEvent.setup();
  await user.click(screen.getByRole("button"));
  await user.click(await screen.findByRole("button", { name: "Clear" }));
}

describe("DashboardDateRangeFilter", () => {
  it("shows the default-range hint when no range is set", () => {
    render(<DashboardDateRangeFilter />);
    expect(screen.getByText("Last 30 days (default)")).toBeInTheDocument();
  });

  it("reflects a range already present in the query string", () => {
    withParams("dateFrom=2026-01-01&dateTo=2026-01-31");
    render(<DashboardDateRangeFilter />);
    expect(
      screen.queryByText("Last 30 days (default)")
    ).not.toBeInTheDocument();
  });

  it("navigates within the default base path", async () => {
    render(<DashboardDateRangeFilter />);
    expect(push()).not.toHaveBeenCalled();
    await applyRange("2026-03-01", "2026-08-31");
    // scroll: true is what Next does when it isn't given.
    expect(push()).toHaveBeenCalledExactlyOnceWith(
      "/dashboard?dateFrom=2026-03-01&dateTo=2026-08-31",
      { scroll: true }
    );
  });

  it("accepts a base path so drilldown pages stay on their own route", async () => {
    // The filter is reused across /dashboard/assets, /liabilities and so on;
    // without basePath every change would bounce the user to the summary page.
    render(<DashboardDateRangeFilter basePath="/dashboard/assets" />);
    expect(screen.getByText("Last 30 days (default)")).toBeInTheDocument();
    await applyRange("2026-03-01", "2026-08-31");
    expect(push()).toHaveBeenCalledExactlyOnceWith(
      "/dashboard/assets?dateFrom=2026-03-01&dateTo=2026-08-31",
      { scroll: true }
    );
  });

  it("drops only the dates when cleared", async () => {
    withParams("month=2026-10&dateFrom=2026-01-01&dateTo=2026-01-31");
    render(<DashboardDateRangeFilter />);
    await clearRange();
    expect(push()).toHaveBeenCalledExactlyOnceWith("/dashboard?month=2026-10", { scroll: true });
  });

  // The Budget tab's chart (Issue #560): its range is on a card, so a change
  // doesn't scroll, and it keeps the category on screen.
  describe("on the Budget tab's chart (#560 AC7, AC9)", () => {
    const BUDGET = "/dashboard/accounting/budget";
    const chartFilter = (category?: string) => (
      <DashboardDateRangeFilter
        basePath={BUDGET}
        placeholder="Last 12 months (default)"
        scroll={false}
        alsoSet={category ? { category } : undefined}
      />
    );

    it("shows its own default-range hint", () => {
      render(chartFilter());
      expect(screen.getByText("Last 12 months (default)")).toBeInTheDocument();
      expect(screen.queryByText("Last 30 days (default)")).not.toBeInTheDocument();
    });

    it("adds the category shown, keeps the month, and doesn't scroll", async () => {
      withParams("month=2026-10");
      render(chartFilter("12"));
      await applyRange("2026-03-01", "2026-08-31");
      expect(push()).toHaveBeenCalledExactlyOnceWith(
        `${BUDGET}?month=2026-10&dateFrom=2026-03-01&dateTo=2026-08-31&category=12`,
        { scroll: false }
      );
    });

    it("replaces a category already there", async () => {
      withParams("category=7&dateFrom=2026-01-01&dateTo=2026-01-31");
      render(chartFilter("12"));
      await applyRange("2026-03-01", "2026-08-31");
      expect(push()).toHaveBeenCalledExactlyOnceWith(
        `${BUDGET}?category=12&dateFrom=2026-03-01&dateTo=2026-08-31`,
        { scroll: false }
      );
    });

    it("keeps the category when the range is cleared", async () => {
      withParams("month=2026-10&dateFrom=2026-01-01&dateTo=2026-01-31");
      render(chartFilter("12"));
      await clearRange();
      expect(push()).toHaveBeenCalledExactlyOnceWith(`${BUDGET}?month=2026-10&category=12`, {
        scroll: false,
      });
    });
  });
});
