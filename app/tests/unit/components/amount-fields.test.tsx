import { describe, it, expect, vi, beforeEach } from "vitest";
import type { ReactElement } from "react";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { BudgetDialog } from "@/components/accounting/budget-dialog";
import { BudgetTotalDialog } from "@/components/accounting/budget-total-dialog";
import { AccountForm } from "@/components/accounts/account-form";
import { RatesAndLimitsDialog } from "@/components/accounts/rates-and-limits-dialog";
import { RecurringTransactionDialog } from "@/components/transactions/recurring-transaction-dialog";
import { TransactionEditRow, type TransactionRowMode } from "@/components/transactions/transaction-edit-row";
import { TransactionForm } from "@/components/transactions/transaction-form";
import type { ActionState } from "@/lib/actions/utils";

// Issue #624: every place with an amount field posts an entry it can't read as
// typed, and keeps it under the refusal. All figures synthetic.

const MESSAGE = "Enter a valid amount";

// One action stands in for all of them: each case renders one form. The real
// ones reach next-auth through lib/auth/guard, which doesn't resolve here.
const { action } = vi.hoisted(() => ({
  action: vi.fn<(prev: ActionState, formData: FormData) => Promise<ActionState>>(),
}));
vi.mock("@/lib/actions/transaction", () => ({
  submitTransaction: action,
  updateTransaction: action,
  duplicateTransaction: action,
}));
vi.mock("@/lib/actions/account", () => ({ createAccount: action, updateAccount: action }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const lookups = {
  accounts: [{ id: 1, name: "Everyday" }],
  types: [{ id: 3, name: "Expense" }],
  categories: [{ id: 9, name: "Food" }],
};
const dialog = { open: true, onOpenChange: vi.fn(), action };
const month = {
  month: { month: "2026-12", label: "December 2026", endsAt: Date.UTC(2027, 0, 1) },
  monthTurned: false,
};

const editRow = (mode: TransactionRowMode) => (
  <table>
    <tbody>
      <TransactionEditRow
        {...lookups}
        mode={mode}
        transactionId={5}
        defaultDate="2026-04-19"
        defaultDescription="Groceries"
        defaultAmount="-82.31"
        defaultAccountId={1}
        defaultRelatedAccountId={null}
        defaultTransactionTypeId={3}
        defaultTransactionCategoryId={9}
        columnSpan={6}
        onCancel={vi.fn()}
        onSaved={vi.fn()}
      />
    </tbody>
  </table>
);

interface Place {
  place: string;
  form: ReactElement;
  /** The form's button. */
  save: string;
  /** The posted field, "amount" unless given. */
  name?: string;
  /** A text field the browser requires before it submits. */
  required?: RegExp;
}

const places: Place[] = [
  { place: "New Transaction", form: <TransactionForm {...lookups} />, save: "Submit", required: /Description/ },
  { place: "the edit row", form: editRow("edit"), save: "Save" },
  { place: "the duplicate row", form: editRow("duplicate"), save: "Save copy" },
  {
    place: "the recurring transaction dialog",
    form: <RecurringTransactionDialog {...dialog} {...lookups} today="2026-11-14" />,
    save: "Add",
  },
  {
    place: "Initial Balance",
    form: <AccountForm accountTypes={[{ id: 1, name: "Checking", liquidityClass: "liquid" }]} defaultTypeId={1} />,
    save: "Create Account",
    name: "initialBalance",
    required: /Account Name/,
  },
  {
    place: "the budget dialog",
    form: <BudgetDialog {...dialog} {...month} categories={lookups.categories} />,
    save: "Add",
  },
  {
    place: "the monthly total dialog",
    form: <BudgetTotalDialog {...dialog} {...month} allocated={0} />,
    save: "Set total",
  },
  {
    place: "Credit limit",
    form: (
      <RatesAndLimitsDialog {...dialog} accountId={7} openedDate="2019-04-02" lastDate="2026-12-21" history={[]} />
    ),
    save: "Add",
    name: "creditLimit",
  },
];

beforeEach(() => {
  action.mockReset();
});

describe("an amount that can't be read", () => {
  it.each(places)("is posted as typed and refused in $place", async ({ form, save, name = "amount", required }) => {
    action.mockResolvedValue({ success: false, errors: { [name]: [MESSAGE] }, message: "Validation failed" });
    const user = userEvent.setup();
    render(form);

    // A dialog moves focus into itself just after it opens, which would take
    // the first characters typed before it.
    const opened = screen.queryByRole("dialog");
    if (opened) {
      await waitFor(() => {
        expect(opened).not.toHaveFocus();
        expect(opened).toContainElement(document.activeElement as HTMLElement);
      });
    }

    if (required) await user.type(screen.getByLabelText(required), "Groceries");
    // The field that posts, or the hidden input's visible neighbor. Not by label: the edit row's has no
    // accessible name yet (Issue #661).
    const field = document.querySelector<HTMLInputElement>(
      `input[name="${name}"][inputmode="decimal"], input[name="${name}"] ~ * input[inputmode="decimal"]`
    )!;
    await user.clear(field);
    await user.type(field, "10k");
    await user.click(screen.getByRole("button", { name: save }));

    await waitFor(() => expect(action).toHaveBeenCalledTimes(1));
    expect(action.mock.calls[0][1].getAll(name)).toEqual(["10k"]);
    expect(await screen.findByText(MESSAGE)).toBeInTheDocument();
    expect(field).toHaveAttribute("aria-invalid", "true");
    expect(field).toHaveValue("10k");
  });
});
