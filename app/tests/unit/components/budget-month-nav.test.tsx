import { describe, it, expect } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { BudgetMonthNav } from "@/components/accounting/budget-month-nav";

// Issue #544 (AC1, AC7). The bounds: budgets go back to March 2026, and it's December.

const PATH = "/dashboard/accounting/budget";

const renderNav = (month: string, earliest = "2026-03", current = "2026-12") =>
  render(<BudgetMonthNav month={month} current={current} earliest={earliest} />);

const nav = () => screen.getByRole("navigation", { name: "Budget month" });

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
