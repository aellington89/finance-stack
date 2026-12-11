import { describe, it, expect, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StopBudgetDialog } from "@/components/accounting/stop-budget-dialog";
import type { Budget, BudgetMonth } from "@/lib/queries/budgets";
import type { ActionState } from "@/lib/actions/utils";

// Issue #542. All figures synthetic.

type Action = (prev: ActionState, formData: FormData) => Promise<ActionState>;

const groceries: Budget = {
  transactionCategoryId: 3,
  category: "Groceries",
  period: "month",
  amount: 600,
  monthlyShare: 600,
  since: "2026-11-01",
};

const MONTH: BudgetMonth = { month: "2026-12", label: "December 2026", endsAt: Date.UTC(2027, 0, 1) };

const renderDialog = (action: Action, monthTurned = false, onOpenChange = vi.fn()) =>
  render(
    <StopBudgetDialog
      open
      onOpenChange={onOpenChange}
      action={action}
      budget={groceries}
      month={MONTH}
      monthTurned={monthTurned}
      focusAfterStop={{ current: null }}
    />
  );

describe("StopBudgetDialog (AC4)", () => {
  it("asks first, saying from which month the budget stops", async () => {
    renderDialog(vi.fn<Action>());
    const dialog = await screen.findByRole("dialog", { name: "Stop this budget?" });
    expect(dialog).toHaveTextContent(
      "Groceries has no budget from December 2026 on. Earlier months keep the cap they had."
    );
  });

  it("posts the category and the month it showed, and closes on success", async () => {
    const user = userEvent.setup();
    const action = vi.fn<Action>(async () => ({ success: true, errors: {}, message: "Budget stopped" }));
    const onOpenChange = vi.fn();
    renderDialog(action, false, onOpenChange);
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Stop budget" }));

    await waitFor(() => expect(action).toHaveBeenCalledTimes(1));
    expect(Object.fromEntries(action.mock.calls[0][1].entries())).toEqual({
      transactionCategoryId: "3",
      loadedMonth: "2026-12",
    });
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  });

  it("keeps the action's refusal in the dialog, such as a month that turned while it was open (AC11)", async () => {
    const user = userEvent.setup();
    const action = vi.fn<Action>(async () => ({
      success: false,
      errors: {},
      message: "The month has changed. Reload to see this month's budgets.",
    }));
    renderDialog(action);
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Stop budget" }));

    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "The month has changed. Reload to see this month's budgets."
    );
  });

  it("says the month has changed, and won't stop, once it has (AC11)", async () => {
    const user = userEvent.setup();
    const action = vi.fn<Action>();
    renderDialog(action, true);
    const dialog = await screen.findByRole("dialog");

    expect(within(dialog).getByRole("status")).toHaveTextContent(
      "The month has changed. Reload to see this month's budgets."
    );
    expect(dialog).not.toHaveTextContent("has no budget from");
    const stop = within(dialog).getByRole("button", { name: "Stop budget" });
    expect(stop).toBeDisabled();
    await user.click(stop);
    expect(action).not.toHaveBeenCalled();
  });
});
