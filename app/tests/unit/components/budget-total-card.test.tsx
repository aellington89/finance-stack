import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { BudgetTotalCard } from "@/components/accounting/budget-total-card";
import type { BudgetMonth, BudgetTotal } from "@/lib/queries/budgets";
import type { ActionState } from "@/lib/actions/utils";
import { MONTH_CHANGED_MESSAGE } from "@/lib/validations/budget";

// Issue #554: the Monthly total card. All figures synthetic.

type Action = (prev: ActionState, formData: FormData) => Promise<ActionState>;

const ok = (message = "") => vi.fn<Action>(async () => ({ success: true, errors: {}, message }));
const refuse = (message: string) => vi.fn<Action>(async () => ({ success: false, errors: {}, message }));

const MONTH: BudgetMonth = { month: "2026-12", label: "December 2026", endsAt: Date.UTC(2027, 0, 1) };
const NEXT_MONTH: BudgetMonth = { month: "2027-01", label: "January 2027", endsAt: Date.UTC(2027, 1, 1) };

const IN_FORCE: BudgetTotal = { total: 4000, allocated: 3250, available: 750, since: "2026-11-01" };
const NONE: BudgetTotal = { total: null, allocated: 3250, available: null, since: null };

type Actions = Partial<Record<"createAction" | "updateAction" | "stopAction", Action>>;

const card = (total: BudgetTotal, actions: Actions = {}, month = MONTH) => (
  <BudgetTotalCard
    total={total}
    month={month}
    createAction={actions.createAction ?? ok()}
    updateAction={actions.updateAction ?? ok()}
    stopAction={actions.stopAction ?? ok()}
  />
);

const realNow = Date.now.bind(Date);

/** Sets the clock `offset` ms from the instant the page's month ends, still ticking. */
function clockAt(offset: number) {
  const shift = realNow() - (MONTH.endsAt + offset);
  vi.spyOn(Date, "now").mockImplementation(() => realNow() - shift);
}

beforeEach(() => clockAt(-3_600_000));

afterEach(() => {
  vi.restoreAllMocks();
});

/** The figure a `<dt>` names, from its `<dd>`. */
const figure = (term: string) => screen.getByText(term, { selector: "dt" }).nextElementSibling;

describe("BudgetTotalCard", () => {
  it("shows the total, allocated, available and the month it started, with Edit and Stop (AC1, AC3)", () => {
    render(card(IN_FORCE));
    // "Current", as the list below is: the page reads today's total even while
    // the spending card shows an earlier month (#544).
    expect(screen.getByText("Current monthly total")).toBeInTheDocument();
    expect(figure("Total")).toHaveTextContent("$4,000.00");
    expect(figure("Allocated")).toHaveTextContent("$3,250.00");
    expect(figure("Available")).toHaveTextContent("$750.00");
    expect(screen.getByText("Since November 2026")).toBeInTheDocument();

    expect(screen.getByRole("button", { name: "Edit total" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Stop total" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Set total" })).not.toBeInTheDocument();
    expect(screen.queryByText(/No monthly total is set/)).not.toBeInTheDocument();
  });

  it("reads $0.00 available when fully allocated", () => {
    render(card({ total: 3250, allocated: 3250, available: 0, since: "2026-12-01" }));
    expect(figure("Available")).toHaveTextContent("$0.00");
    expect(screen.queryByText(/Over by/)).not.toBeInTheDocument();
  });

  it("says Over by in words, with an alert icon, when allocated is over the total (AC3)", () => {
    render(card({ total: 3000, allocated: 3250, available: -250, since: "2026-12-01" }));
    const available = figure("Available")!;
    expect(available).toHaveTextContent("Over by $250.00");
    expect(available.querySelector("svg")).toHaveAttribute("aria-hidden", "true");
    // The words carry it: no negative amount anywhere on the card.
    expect(document.body).not.toHaveTextContent("-$250.00");
    expect(document.body).not.toHaveTextContent("−$250.00");
  });

  it("says no total is set and what the budgets add up to, offering Set total", () => {
    render(card(NONE));
    expect(
      screen.getByText(
        "No monthly total is set, so category budgets can be any amount. They add up to $3,250.00 a month."
      )
    ).toBeInTheDocument();
    expect(screen.queryByRole("term")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Set total" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Edit total" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Stop total" })).not.toBeInTheDocument();
  });

  it("drops the second sentence when there are no budgets", () => {
    render(card({ total: null, allocated: 0, available: null, since: null }));
    expect(
      screen.getByText("No monthly total is set, so category budgets can be any amount.", { exact: true })
    ).toBeInTheDocument();
    expect(screen.queryByText(/add up to/)).not.toBeInTheDocument();
  });

  it("reaches Edit total, then Stop total, by Tab (AC10)", async () => {
    const user = userEvent.setup();
    render(card(IN_FORCE));
    await user.tab();
    expect(screen.getByRole("button", { name: "Edit total" })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole("button", { name: "Stop total" })).toHaveFocus();
  });

  it("says the month has changed, and won't save, when a dialog opens after it ends", async () => {
    clockAt(60_000);
    const user = userEvent.setup();
    const createAction = ok();
    render(card(NONE, { createAction }));
    await user.click(screen.getByRole("button", { name: "Set total" }));
    const dialog = await screen.findByRole("dialog", { name: "Set monthly total" });

    expect(within(dialog).getByRole("status")).toHaveTextContent(
      "The month has changed. Reload to see this month's budgets."
    );
    const set = within(dialog).getByRole("button", { name: "Set total" });
    expect(set).toBeDisabled();
    await user.click(set);
    expect(createAction).not.toHaveBeenCalled();
  });

  describe("keeps the month a dialog opened with when a refusal brings in the next one", () => {
    it("set: still applies from December and posts it, so a second press is refused too", async () => {
      const user = userEvent.setup();
      const createAction = refuse(MONTH_CHANGED_MESSAGE);
      const { rerender } = render(card(NONE, { createAction }));
      await user.click(screen.getByRole("button", { name: "Set total" }));
      const dialog = await screen.findByRole("dialog", { name: "Set monthly total" });
      await user.type(within(dialog).getByLabelText("Amount *"), "4000");
      await user.click(within(dialog).getByRole("button", { name: "Set total" }));
      await within(dialog).findByText(MONTH_CHANGED_MESSAGE);

      // The refusal revalidates, and the page now reads January.
      rerender(card(NONE, { createAction }, NEXT_MONTH));
      expect(dialog).toHaveTextContent("Applies from December 2026.");
      expect(dialog).not.toHaveTextContent("January 2027");
      await user.click(within(dialog).getByRole("button", { name: "Set total" }));
      await waitFor(() => expect(createAction).toHaveBeenCalledTimes(2));
      expect(createAction.mock.calls[1][1].get("loadedMonth")).toBe("2026-12");
    });

    it("stop: still says December and posts it", async () => {
      const user = userEvent.setup();
      const stopAction = refuse(MONTH_CHANGED_MESSAGE);
      const { rerender } = render(card(IN_FORCE, { stopAction }));
      await user.click(screen.getByRole("button", { name: "Stop total" }));
      const dialog = await screen.findByRole("dialog", { name: "Stop the monthly total?" });
      await user.click(within(dialog).getByRole("button", { name: "Stop total" }));
      await within(dialog).findByRole("alert");

      rerender(card(IN_FORCE, { stopAction }, NEXT_MONTH));
      expect(dialog).toHaveTextContent("From December 2026, category budgets can be any amount.");
      expect(dialog).not.toHaveTextContent("January 2027");
      await user.click(within(dialog).getByRole("button", { name: "Stop total" }));
      await waitFor(() => expect(stopAction).toHaveBeenCalledTimes(2));
      expect(stopAction.mock.calls[1][1].get("loadedMonth")).toBe("2026-12");
    });
  });

  describe("keeps focus on the card's first button (AC10)", () => {
    it("after a set: Set total becomes Edit total, the same button", async () => {
      const user = userEvent.setup();
      const { rerender } = render(card(NONE, { createAction: ok("Monthly total saved") }));
      const button = screen.getByRole("button", { name: "Set total" });
      await user.click(button);
      const dialog = await screen.findByRole("dialog", { name: "Set monthly total" });
      await user.type(within(dialog).getByLabelText("Amount *"), "4000");
      await user.click(within(dialog).getByRole("button", { name: "Set total" }));
      await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());

      // The page's revalidation renders the card with the new total.
      rerender(card(IN_FORCE));
      await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Edit total" })));
      expect(document.activeElement).toBe(button);
    });

    it("after an edit: Edit total keeps it", async () => {
      const user = userEvent.setup();
      const { rerender } = render(card(IN_FORCE, { updateAction: ok("Monthly total updated") }));
      const button = screen.getByRole("button", { name: "Edit total" });
      await user.click(button);
      const dialog = await screen.findByRole("dialog", { name: "Edit monthly total" });
      await user.clear(within(dialog).getByLabelText("Amount *"));
      await user.type(within(dialog).getByLabelText("Amount *"), "4500");
      await user.click(within(dialog).getByRole("button", { name: "Save Changes" }));
      await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());

      rerender(card({ ...IN_FORCE, total: 4500, available: 1250 }));
      await waitFor(() => expect(document.activeElement).toBe(button));
      expect(button).toHaveAccessibleName("Edit total");
    });

    it("after a stop: Stop total goes, and focus lands on Set total", async () => {
      const user = userEvent.setup();
      const { rerender } = render(card(IN_FORCE, { stopAction: ok("Monthly total stopped") }));
      const button = screen.getByRole("button", { name: "Edit total" });
      await user.click(screen.getByRole("button", { name: "Stop total" }));
      const dialog = await screen.findByRole("dialog", { name: "Stop the monthly total?" });
      await user.click(within(dialog).getByRole("button", { name: "Stop total" }));
      await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());

      rerender(card(NONE));
      expect(screen.queryByRole("button", { name: "Stop total" })).not.toBeInTheDocument();
      await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Set total" })));
      expect(document.activeElement).toBe(button);
    });

    it("after a refused stop, once the total is gone, on Set total", async () => {
      const user = userEvent.setup();
      // Stopped in another tab: the refusal revalidates, and Stop total goes.
      const { rerender } = render(card(IN_FORCE, { stopAction: refuse("Monthly total not found") }));
      const button = screen.getByRole("button", { name: "Edit total" });
      await user.click(screen.getByRole("button", { name: "Stop total" }));
      const dialog = await screen.findByRole("dialog", { name: "Stop the monthly total?" });
      await user.click(within(dialog).getByRole("button", { name: "Stop total" }));
      await within(dialog).findByRole("alert");

      rerender(card(NONE));
      // Only the dialog's own Stop total is left.
      expect(screen.getAllByRole("button", { name: "Stop total" })).toEqual([
        within(dialog).getByRole("button", { name: "Stop total" }),
      ]);
      await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
      await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
      await waitFor(() => expect(document.activeElement).toBe(button));
      expect(button).toHaveAccessibleName("Set total");
    });

    it("after a refused stop that leaves the total: back on Stop total", async () => {
      const user = userEvent.setup();
      const { rerender } = render(card(IN_FORCE, { stopAction: refuse(MONTH_CHANGED_MESSAGE) }));
      const stop = screen.getByRole("button", { name: "Stop total" });
      await user.click(stop);
      const dialog = await screen.findByRole("dialog", { name: "Stop the monthly total?" });
      await user.click(within(dialog).getByRole("button", { name: "Stop total" }));
      await within(dialog).findByRole("alert");

      rerender(card(IN_FORCE, {}, NEXT_MONTH));
      await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
      await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
      await waitFor(() => expect(stop).toHaveFocus());
    });

    it("after a cancelled stop: back on Stop total", async () => {
      const user = userEvent.setup();
      render(card(IN_FORCE));
      const stop = screen.getByRole("button", { name: "Stop total" });
      await user.click(stop);
      const dialog = await screen.findByRole("dialog", { name: "Stop the monthly total?" });
      await user.click(within(dialog).getByRole("button", { name: "Cancel" }));

      await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
      await waitFor(() => expect(stop).toHaveFocus());
    });
  });
});
