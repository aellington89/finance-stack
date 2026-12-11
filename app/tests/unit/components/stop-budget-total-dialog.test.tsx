import { describe, it, expect, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StopBudgetTotalDialog } from "@/components/accounting/stop-budget-total-dialog";
import type { BudgetMonth } from "@/lib/queries/budgets";
import type { ActionState } from "@/lib/actions/utils";

// Issue #554.

type Action = (prev: ActionState, formData: FormData) => Promise<ActionState>;

const MONTH: BudgetMonth = { month: "2026-12", label: "December 2026", endsAt: Date.UTC(2027, 0, 1) };

const renderDialog = (action: Action, monthTurned = false, onOpenChange = vi.fn()) =>
  render(
    <StopBudgetTotalDialog
      open
      onOpenChange={onOpenChange}
      action={action}
      month={MONTH}
      monthTurned={monthTurned}
      focusAfterStop={{ current: null }}
    />
  );

describe("StopBudgetTotalDialog (AC1)", () => {
  it("asks first, saying from which month category budgets can be any amount", async () => {
    renderDialog(vi.fn<Action>());
    const dialog = await screen.findByRole("dialog", { name: "Stop the monthly total?" });
    expect(dialog).toHaveTextContent(
      "From December 2026, category budgets can be any amount. Earlier months keep their total."
    );
  });

  it("posts the month it showed, and closes on success", async () => {
    const user = userEvent.setup();
    const action = vi.fn<Action>(async () => ({ success: true, errors: {}, message: "Monthly total stopped" }));
    const onOpenChange = vi.fn();
    renderDialog(action, false, onOpenChange);
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Stop total" }));

    await waitFor(() => expect(action).toHaveBeenCalledTimes(1));
    expect(Object.fromEntries(action.mock.calls[0][1].entries())).toEqual({ loadedMonth: "2026-12" });
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  });

  it("keeps the action's refusal in the dialog", async () => {
    const user = userEvent.setup();
    const action = vi.fn<Action>(async () => ({ success: false, errors: {}, message: "Monthly total not found" }));
    renderDialog(action);
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Stop total" }));

    expect(await within(dialog).findByRole("alert")).toHaveTextContent("Monthly total not found");
  });

  it("says the month has changed, and won't stop, once it has", async () => {
    const user = userEvent.setup();
    const action = vi.fn<Action>();
    renderDialog(action, true);
    const dialog = await screen.findByRole("dialog");

    expect(within(dialog).getByRole("status")).toHaveTextContent(
      "The month has changed. Reload to see this month's budgets."
    );
    expect(dialog).not.toHaveTextContent("can be any amount");
    const stop = within(dialog).getByRole("button", { name: "Stop total" });
    expect(stop).toBeDisabled();
    await user.click(stop);
    expect(action).not.toHaveBeenCalled();
  });
});
