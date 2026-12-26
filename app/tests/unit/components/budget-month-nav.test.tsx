import { afterEach, describe, it, expect, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useSearchParams } from "next/navigation";
import { BudgetMonthNav, ThisMonthLink } from "@/components/accounting/budget-month-nav";

// Issue #544 (AC1, AC7). The bounds: budgets go back to March 2026, and it's December.

const PATH = "/dashboard/accounting/budget";

const renderNav = (month: string, earliest = "2026-03", current = "2026-12") =>
  render(<BudgetMonthNav month={month} current={current} earliest={earliest} />);

const nav = () => screen.getByRole("navigation", { name: "Budget month" });

// A press is module state, taken by the nav's next month change. Render one
// month no test uses, so a press a test left unconsumed can't reach the next.
afterEach(() => {
  renderNav("1900-01", "1900-01").unmount();
});

describe("BudgetMonthNav", () => {
  it("shows an earlier month between links a month either way, with This month (AC1)", () => {
    renderNav("2026-11");

    expect(within(nav()).getByText("November 2026")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Previous month: October 2026" })).toHaveAttribute(
      "href",
      `${PATH}?month=2026-10`
    );
    // The current month is the page with no parameter.
    expect(screen.getByRole("link", { name: "Next month: December 2026" })).toHaveAttribute(
      "href",
      PATH
    );
    expect(screen.getByRole("link", { name: "This month" })).toHaveAttribute("href", PATH);
  });

  it("disables › on the current month and offers no This month (AC1)", () => {
    renderNav("2026-12");

    expect(within(nav()).getByText("December 2026")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Next month" })).toBeDisabled();
    expect(screen.queryByRole("link", { name: /^Next month/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "This month" })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Previous month: November 2026" })).toHaveAttribute(
      "href",
      `${PATH}?month=2026-11`
    );
  });

  it("disables ‹ on the earliest month with a budget change (AC1)", () => {
    renderNav("2026-03");

    expect(screen.getByRole("button", { name: "Previous month" })).toBeDisabled();
    expect(screen.queryByRole("link", { name: /^Previous month/ })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Next month: April 2026" })).toHaveAttribute(
      "href",
      `${PATH}?month=2026-04`
    );
  });

  it("disables both on a current month that is also the earliest (AC1)", () => {
    renderNav("2026-12", "2026-12");

    expect(screen.getByRole("button", { name: "Previous month" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Next month" })).toBeDisabled();
    expect(screen.queryAllByRole("link")).toHaveLength(0);
  });

  it("pages across the turn of a year (AC1)", () => {
    renderNav("2026-01", "2025-06");

    expect(screen.getByRole("link", { name: "Previous month: December 2025" })).toHaveAttribute(
      "href",
      `${PATH}?month=2025-12`
    );
    expect(screen.getByRole("link", { name: "Next month: February 2026" })).toHaveAttribute(
      "href",
      `${PATH}?month=2026-02`
    );
  });

  // Issue #560: the chart's range and category share the address.
  describe("keeps the chart's parameters (#560 AC7)", () => {
    const CHART = "dateFrom=2026-03-01&dateTo=2026-08-31&category=12";
    const withParams = (qs: string) =>
      vi.mocked(useSearchParams).mockReturnValue(
        new URLSearchParams(qs) as unknown as ReturnType<typeof useSearchParams>
      );
    const link = (name: string) => screen.getByRole("link", { name });

    it("changes only the month with ‹ and ›", () => {
      withParams(`month=2026-10&${CHART}`);
      renderNav("2026-10");

      expect(link("Previous month: September 2026")).toHaveAttribute(
        "href",
        `${PATH}?month=2026-09&${CHART}`
      );
      expect(link("Next month: November 2026")).toHaveAttribute(
        "href",
        `${PATH}?month=2026-11&${CHART}`
      );
    });

    it("adds the month with ‹ from the current one, which has none", () => {
      withParams(CHART);
      renderNav("2026-12");
      expect(link("Previous month: November 2026")).toHaveAttribute(
        "href",
        `${PATH}?${CHART}&month=2026-11`
      );
    });

    it("drops only the month with › to the current one, and This month", () => {
      withParams(`month=2026-11&${CHART}`);
      renderNav("2026-11");
      expect(link("Next month: December 2026")).toHaveAttribute("href", `${PATH}?${CHART}`);
      expect(link("This month")).toHaveAttribute("href", `${PATH}?${CHART}`);
    });

    it("drops only the month with This month from one that can't be shown", () => {
      withParams(`month=banana&${CHART}`);
      render(<ThisMonthLink />);
      expect(link("This month")).toHaveAttribute("href", `${PATH}?${CHART}`);
    });
  });

  it("reaches ‹, › and This month by Tab in that order (AC7)", async () => {
    const user = userEvent.setup();
    renderNav("2026-11");

    await user.tab();
    expect(screen.getByRole("link", { name: "Previous month: October 2026" })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole("link", { name: "Next month: December 2026" })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole("link", { name: "This month" })).toHaveFocus();
  });

  it("skips a disabled bound in the Tab order (AC7)", async () => {
    const user = userEvent.setup();
    renderNav("2026-03");

    await user.tab();
    expect(screen.getByRole("link", { name: "Next month: April 2026" })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole("link", { name: "This month" })).toHaveFocus();
  });

  // Pressing a control that the next month doesn't render (This month, or an
  // arrow landing on a bound) would drop focus to <body>; the nav moves it to
  // a control that stays. Each case presses Enter, then re-renders the month
  // the link goes to, as Next does on arrival.
  describe("keeps focus in the nav after a press (AC7)", () => {
    const pressAndArrive = async (
      linkName: string,
      from: { month: string; earliest?: string },
      to: string
    ) => {
      const user = userEvent.setup();
      const { rerender } = renderNav(from.month, from.earliest);
      screen.getByRole("link", { name: linkName }).focus();
      await user.keyboard("{Enter}");
      rerender(
        <BudgetMonthNav month={to} current="2026-12" earliest={from.earliest ?? "2026-03"} />
      );
    };

    it("moves focus to ‹ when This month lands on the current month", async () => {
      await pressAndArrive("This month", { month: "2026-10" }, "2026-12");
      expect(screen.getByRole("link", { name: "Previous month: November 2026" })).toHaveFocus();
    });

    it("moves focus to ‹ when › lands on the current month", async () => {
      await pressAndArrive("Next month: December 2026", { month: "2026-11" }, "2026-12");
      expect(screen.getByRole("link", { name: "Previous month: November 2026" })).toHaveFocus();
    });

    it("moves focus to › when ‹ lands on the earliest month", async () => {
      await pressAndArrive("Previous month: March 2026", { month: "2026-04" }, "2026-03");
      expect(screen.getByRole("link", { name: "Next month: April 2026" })).toHaveFocus();
    });

    it("leaves focus on the arrow when a press lands between the bounds", async () => {
      await pressAndArrive("Previous month: September 2026", { month: "2026-10" }, "2026-09");
      expect(screen.getByRole("link", { name: "Previous month: August 2026" })).toHaveFocus();
    });

    it("leaves focus alone when the pressed arrow stays, even on <body>", () => {
      // Safari's mouse click doesn't focus a link, so focus is still on <body>.
      const { rerender } = renderNav("2026-10");
      fireEvent.click(screen.getByRole("link", { name: "Previous month: September 2026" }));
      rerender(<BudgetMonthNav month="2026-09" current="2026-12" earliest="2026-03" />);
      expect(document.body).toHaveFocus();
    });

    it("moves focus to ‹ when This month lands after the month has turned", async () => {
      const user = userEvent.setup();
      const { rerender } = renderNav("2026-10");
      screen.getByRole("link", { name: "This month" }).focus();
      await user.keyboard("{Enter}");
      rerender(<BudgetMonthNav month="2027-01" current="2027-01" earliest="2026-03" />);
      expect(screen.getByRole("link", { name: "Previous month: December 2026" })).toHaveFocus();
    });

    it("doesn't take focus on a first render", () => {
      renderNav("2026-12");
      expect(document.body).toHaveFocus();
    });
  });

  it("announces the month shown as it changes", () => {
    renderNav("2026-11");
    expect(within(nav()).getByText("November 2026")).toHaveAttribute("aria-live", "polite");
  });

  it("draws its links with the outline's border, not the base's transparent one", () => {
    // buttonVariants() unmerged keeps border-transparent beside border-border,
    // and the stylesheet's order then hides the outline in the light theme.
    renderNav("2026-11");
    for (const link of screen.getAllByRole("link")) {
      expect(link).toHaveClass("border-border");
      expect(link).not.toHaveClass("border-transparent");
    }
  });
});
