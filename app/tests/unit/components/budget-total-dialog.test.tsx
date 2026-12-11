import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { BudgetTotalCard } from "@/components/accounting/budget-total-card";
import type { BudgetMonth, BudgetTotal } from "@/lib/queries/budgets";
import type { ActionState } from "@/lib/actions/utils";

// Issue #554: the set and edit dialog for the monthly total, opened from its
// card. All figures synthetic.

type Action = (prev: ActionState, formData: FormData) => Promise<ActionState>;

const ok = () => vi.fn<Action>(async () => ({ success: true, errors: {}, message: "" }));

const MONTH: BudgetMonth = { month: "2026-12", label: "December 2026", endsAt: Date.UTC(2027, 0, 1) };

const IN_FORCE: BudgetTotal = { total: 4000, allocated: 3250, available: 750, since: "2026-11-01" };
const NONE: BudgetTotal = { total: null, allocated: 3250, available: null, since: null };
const NOTHING: BudgetTotal = { total: null, allocated: 0, available: null, since: null };

const renderCard = (total: BudgetTotal, actions: Partial<Record<"createAction" | "updateAction", Action>> = {}) =>
  render(
    <BudgetTotalCard
      total={total}
      month={MONTH}
      createAction={actions.createAction ?? ok()}
      updateAction={actions.updateAction ?? ok()}
      stopAction={ok()}
    />
  );

const realNow = Date.now.bind(Date);

beforeEach(() => {
  const shift = realNow() - (MONTH.endsAt - 3_600_000);
  vi.spyOn(Date, "now").mockImplementation(() => realNow() - shift);
});

afterEach(() => {
  vi.restoreAllMocks();
});

async function openSet(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: "Set total" }));
  return screen.findByRole("dialog", { name: "Set monthly total" });
}

describe("BudgetTotalDialog", () => {
  it("sets a total, posting the whole form with the month it showed (AC1)", async () => {
    const user = userEvent.setup();
    const createAction = ok();
    renderCard(NONE, { createAction });
    const dialog = await openSet(user);

    expect(dialog).toHaveTextContent("Applies from December 2026. Earlier months keep their total.");
    const amount = within(dialog).getByLabelText("Amount *");
    expect(amount).toHaveValue("");
    await user.type(amount, "4000");
    await user.click(within(dialog).getByRole("button", { name: "Set total" }));

    await waitFor(() => expect(createAction).toHaveBeenCalledTimes(1));
    expect(Object.fromEntries(createAction.mock.calls[0][1].entries())).toEqual({
      amount: "4000.00",
      loadedMonth: "2026-12",
    });
  });

  it("edits the total, prefilled, posting the whole form (AC1)", async () => {
    const user = userEvent.setup();
    const updateAction = ok();
    renderCard(IN_FORCE, { updateAction });
    await user.click(screen.getByRole("button", { name: "Edit total" }));
    const dialog = await screen.findByRole("dialog", { name: "Edit monthly total" });

    const amount = within(dialog).getByLabelText("Amount *");
    expect(amount).toHaveValue("4000.00");
    await user.clear(amount);
    await user.type(amount, "4500");
    await user.click(within(dialog).getByRole("button", { name: "Save Changes" }));

    await waitFor(() => expect(updateAction).toHaveBeenCalledTimes(1));
    expect(Object.fromEntries(updateAction.mock.calls[0][1].entries())).toEqual({
      amount: "4500.00",
      loadedMonth: "2026-12",
    });
  });

  it("says what the budgets add up to under the amount, tied to it", async () => {
    const user = userEvent.setup();
    renderCard(NONE);
    const dialog = await openSet(user);
    expect(within(dialog).getByLabelText("Amount *")).toHaveAccessibleDescription(
      "Category budgets add up to $3,250.00 a month."
    );
  });

  it("has no hint, and no description, with no budgets", async () => {
    const user = userEvent.setup();
    renderCard(NOTHING);
    const dialog = await openSet(user);
    expect(dialog).not.toHaveTextContent("add up to");
    expect(within(dialog).getByLabelText("Amount *")).not.toHaveAttribute("aria-describedby");
  });

  it("shows a total below allocated under the amount, and not again as an alert (AC6)", async () => {
    const user = userEvent.setup();
    const message = "The total can't be less than the $3,250.00 allocated to category budgets.";
    const createAction = vi.fn<Action>(async () => ({ success: false, errors: { amount: [message] }, message }));
    renderCard(NONE, { createAction });
    const dialog = await openSet(user);
    await user.type(within(dialog).getByLabelText("Amount *"), "3000");
    await user.click(within(dialog).getByRole("button", { name: "Set total" }));

    expect(await within(dialog).findByText(message)).toBeInTheDocument();
    expect(within(dialog).getByLabelText("Amount *")).toHaveAttribute("aria-invalid", "true");
    // Read with the field, since it isn't an alert: the hint, then the error.
    expect(within(dialog).getByLabelText("Amount *")).toHaveAccessibleDescription(
      `Category budgets add up to $3,250.00 a month. ${message}`
    );
    expect(within(dialog).queryByRole("alert")).not.toBeInTheDocument();
  });

  it("keeps a refusal no field shows in the dialog, such as a total set meanwhile", async () => {
    const user = userEvent.setup();
    const createAction = vi.fn<Action>(async () => ({
      success: false,
      errors: {},
      message: "A monthly total is already set.",
    }));
    renderCard(NONE, { createAction });
    const dialog = await openSet(user);
    await user.type(within(dialog).getByLabelText("Amount *"), "4000");
    await user.click(within(dialog).getByRole("button", { name: "Set total" }));

    expect(await within(dialog).findByRole("alert")).toHaveTextContent("A monthly total is already set.");
  });

  it("closes on success", async () => {
    const user = userEvent.setup();
    const createAction = vi.fn<Action>(async () => ({ success: true, errors: {}, message: "Monthly total saved" }));
    renderCard(NONE, { createAction });
    const dialog = await openSet(user);
    await user.type(within(dialog).getByLabelText("Amount *"), "4000");
    await user.click(within(dialog).getByRole("button", { name: "Set total" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });
});
