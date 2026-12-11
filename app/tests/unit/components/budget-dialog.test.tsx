import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { BudgetsCard } from "@/components/accounting/budgets-card";
import type { Budget, BudgetMonth } from "@/lib/queries/budgets";
import type { ActionState } from "@/lib/actions/utils";

// Issue #542: the add and edit dialog, opened from the card so the picker
// sees which categories already have a budget. All figures synthetic.

type Action = (prev: ActionState, formData: FormData) => Promise<ActionState>;

const ok = () => vi.fn<Action>(async () => ({ success: true, errors: {}, message: "" }));

const groceries: Budget = {
  transactionCategoryId: 3,
  category: "Groceries",
  period: "year",
  amount: 600,
  monthlyShare: 50,
  since: "2026-11-01",
};

const categories = [
  { id: 5, name: "Dining" },
  { id: 3, name: "Groceries" },
  { id: 7, name: "Other" },
];

const MONTH: BudgetMonth = { month: "2026-12", label: "December 2026", endsAt: Date.UTC(2027, 0, 1) };

const renderCard = (
  budgets: Budget[],
  actions: Partial<Record<"createAction" | "updateAction", ReturnType<typeof ok>>> = {}
) =>
  render(
    <BudgetsCard
      budgets={budgets}
      categories={categories}
      month={MONTH}
      hasHistory={budgets.length > 0}
      total={{ total: null, allocated: 0, available: null, since: null }}
      createAction={actions.createAction ?? ok()}
      updateAction={actions.updateAction ?? ok()}
      stopAction={ok()}
    />
  );

const hiddenFields = (dialog: HTMLElement) =>
  Object.fromEntries(
    Array.from(dialog.querySelectorAll<HTMLInputElement>('form input[type="hidden"]')).map((i) => [i.name, i.value])
  );

// Read before any spy, so a test that moves the clock again doesn't chain onto
// the last one.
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

describe("BudgetDialog", () => {
  it("offers only categories with no budget (AC5)", async () => {
    const user = userEvent.setup();
    renderCard([groceries]);
    await user.click(screen.getByRole("button", { name: "Add budget" }));
    const dialog = await screen.findByRole("dialog", { name: "Add budget" });

    await user.click(within(dialog).getByLabelText("Category *"));
    const options = await screen.findAllByRole("option");
    expect(options.map((o) => o.textContent)).toEqual(["Dining", "Other"]);
  });

  it("adds monthly by default, posting the month it showed", async () => {
    const user = userEvent.setup();
    const createAction = ok();
    renderCard([], { createAction });
    await user.click(screen.getByRole("button", { name: "Add budget" }));
    const dialog = await screen.findByRole("dialog", { name: "Add budget" });

    expect(dialog).toHaveTextContent("Applies from December 2026. Earlier months keep their cap.");
    expect(hiddenFields(dialog)).toMatchObject({ period: "month", loadedMonth: "2026-12", transactionCategoryId: "" });

    await user.click(within(dialog).getByLabelText("Category *"));
    await user.click(await screen.findByRole("option", { name: "Dining" }));
    await user.type(within(dialog).getByLabelText("Amount *"), "450");
    await user.click(within(dialog).getByRole("button", { name: "Add" }));

    await waitFor(() => expect(createAction).toHaveBeenCalledTimes(1));
    const posted = Object.fromEntries(createAction.mock.calls[0][1].entries());
    // The amount field writes two places when it loses focus.
    expect(posted).toEqual({ transactionCategoryId: "5", period: "month", amount: "450.00", loadedMonth: "2026-12" });
  });

  it("edits the period and amount of a fixed category, prefilled", async () => {
    const user = userEvent.setup();
    const updateAction = ok();
    renderCard([groceries], { updateAction });
    await user.click(screen.getByRole("button", { name: "Edit budget Groceries" }));
    const dialog = await screen.findByRole("dialog", { name: "Edit budget" });

    // Shown, not offered: a budget's identity is its category.
    expect(within(dialog).queryByLabelText("Category *")).not.toBeInTheDocument();
    expect(within(dialog).getByRole("term")).toHaveTextContent("Category");
    expect(within(dialog).getByRole("definition")).toHaveTextContent("Groceries");
    expect(within(dialog).getByLabelText("Amount *")).toHaveValue("600.00");
    expect(dialog).toHaveTextContent("Applies from December 2026. Earlier months keep their cap.");
    expect(hiddenFields(dialog)).toMatchObject({
      transactionCategoryId: "3",
      period: "year",
      amount: "600.00",
      loadedMonth: "2026-12",
    });

    // Groceries is yearly here, so Monthly is a change.
    await user.click(within(dialog).getByLabelText("Period *"));
    await user.click(await screen.findByRole("option", { name: "Monthly" }));
    const amount = within(dialog).getByLabelText("Amount *");
    await user.clear(amount);
    await user.type(amount, "7200");

    await user.click(within(dialog).getByRole("button", { name: "Save Changes" }));
    await waitFor(() => expect(updateAction).toHaveBeenCalledTimes(1));
    expect(Object.fromEntries(updateAction.mock.calls[0][1].entries())).toEqual({
      loadedMonth: "2026-12",
      transactionCategoryId: "3",
      period: "month",
      amount: "7200.00",
    });
  });

  it("says the month has changed, and won't save, when opened after it ends (AC11)", async () => {
    clockAt(60_000);
    const user = userEvent.setup();
    const createAction = ok();
    renderCard([], { createAction });
    await user.click(screen.getByRole("button", { name: "Add budget" }));
    const dialog = await screen.findByRole("dialog", { name: "Add budget" });

    expect(within(dialog).getByRole("status")).toHaveTextContent(
      "The month has changed. Reload to see this month's budgets."
    );
    expect(dialog).not.toHaveTextContent("Applies from");
    const add = within(dialog).getByRole("button", { name: "Add" });
    expect(add).toBeDisabled();
    expect(add).toHaveAccessibleDescription("The month has changed. Reload to see this month's budgets.");
    await user.click(add);
    expect(createAction).not.toHaveBeenCalled();
  });

  it("checks the month again each time a dialog opens", async () => {
    const user = userEvent.setup();
    renderCard([groceries]);
    await user.click(screen.getByRole("button", { name: "Edit budget Groceries" }));
    let dialog = await screen.findByRole("dialog", { name: "Edit budget" });
    expect(within(dialog).getByRole("button", { name: "Save Changes" })).toBeEnabled();
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());

    clockAt(1_000);
    await user.click(screen.getByRole("button", { name: "Edit budget Groceries" }));
    dialog = await screen.findByRole("dialog", { name: "Edit budget" });
    expect(within(dialog).getByRole("button", { name: "Save Changes" })).toBeDisabled();
  });

  it("shows the action's field errors and its message", async () => {
    const user = userEvent.setup();
    const createAction = vi.fn<Action>(async () => ({
      success: false,
      errors: { amount: ["Enter a positive dollar amount (e.g. 600 or 99.50)"] },
      message: "Validation failed",
    }));
    renderCard([], { createAction });
    await user.click(screen.getByRole("button", { name: "Add budget" }));
    const dialog = await screen.findByRole("dialog", { name: "Add budget" });
    await user.click(within(dialog).getByRole("button", { name: "Add" }));

    expect(await within(dialog).findByText("Enter a positive dollar amount (e.g. 600 or 99.50)")).toBeInTheDocument();
    expect(within(dialog).getByLabelText("Amount *")).toHaveAttribute("aria-invalid", "true");
  });

  it("keeps a refusal no field shows in the dialog, such as a budget added meanwhile (AC5)", async () => {
    const user = userEvent.setup();
    const createAction = vi.fn<Action>(async () => ({
      success: false,
      errors: {},
      message: "This category already has a budget.",
    }));
    renderCard([], { createAction });
    await user.click(screen.getByRole("button", { name: "Add budget" }));
    const dialog = await screen.findByRole("dialog", { name: "Add budget" });
    await user.click(within(dialog).getByRole("button", { name: "Add" }));

    expect(await within(dialog).findByRole("alert")).toHaveTextContent("This category already has a budget.");
  });

  it("doesn't repeat a refusal its field already shows", async () => {
    const user = userEvent.setup();
    const createAction = vi.fn<Action>(async () => ({
      success: false,
      errors: { amount: ["Enter a positive dollar amount (e.g. 600 or 99.50)"] },
      message: "Validation failed",
    }));
    renderCard([], { createAction });
    await user.click(screen.getByRole("button", { name: "Add budget" }));
    const dialog = await screen.findByRole("dialog", { name: "Add budget" });
    await user.click(within(dialog).getByRole("button", { name: "Add" }));

    await within(dialog).findByText("Enter a positive dollar amount (e.g. 600 or 99.50)");
    expect(within(dialog).queryByRole("alert")).not.toBeInTheDocument();
  });

  it("closes on success", async () => {
    const user = userEvent.setup();
    const createAction = vi.fn<Action>(async () => ({ success: true, errors: {}, message: "Budget saved" }));
    renderCard([], { createAction });
    await user.click(screen.getByRole("button", { name: "Add budget" }));
    const dialog = await screen.findByRole("dialog", { name: "Add budget" });
    await user.click(within(dialog).getByRole("button", { name: "Add" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });
});
