import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  TransactionEditRow,
  type TransactionRowMode,
} from "@/components/transactions/transaction-edit-row";
import {
  duplicateTransaction,
  updateTransaction,
} from "@/lib/actions/transaction";

// Both actions reach next-auth through lib/auth/guard, which does not resolve
// under jsdom; the row's contract is what it keeps and what it submits.
vi.mock("@/lib/actions/transaction", () => ({
  updateTransaction: vi.fn(async () => ({ success: false, errors: {}, message: "" })),
  duplicateTransaction: vi.fn(async () => ({ success: false, errors: {}, message: "" })),
  deleteTransaction: vi.fn(),
}));

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

const props = {
  transactionId: 5,
  defaultDate: "2026-04-19",
  defaultDescription: "Groceries",
  defaultAmount: "-82.31",
  defaultAccountId: 1,
  defaultRelatedAccountId: null,
  defaultTransactionTypeId: 3,
  defaultTransactionCategoryId: 9,
  accounts: [
    { id: 1, name: "Everyday" },
    { id: 2, name: "Savings" },
  ],
  types: [
    { id: 3, name: "Expense" },
    { id: 4, name: "Transfer" },
  ],
  categories: [
    { id: 9, name: "Food" },
    { id: 10, name: "Fuel" },
  ],
  columnSpan: 6,
};

function renderRow(mode: TransactionRowMode) {
  return render(
    <table>
      <tbody>
        <TransactionEditRow
          {...props}
          mode={mode}
          onCancel={vi.fn()}
          onSaved={vi.fn()}
        />
      </tbody>
    </table>
  );
}

const refusal = {
  success: false,
  errors: {
    relatedAccountId: ["Related account must be different from the primary account"],
  },
  message: "Validation failed",
};

// Issue #614. React resets a form's uncontrolled fields once its action
// finishes, refused or not, so a description kept only in the DOM went back to
// the row's saved one while the other fields kept the user's edits.
describe.each([
  { mode: "edit" as const, action: updateTransaction, save: "Save", idField: "transactionId" },
  {
    mode: "duplicate" as const,
    action: duplicateTransaction,
    save: "Save copy",
    idField: "sourceTransactionId",
  },
])("TransactionEditRow ($mode) after a refused save", ({ mode, action, save, idField }) => {
  beforeEach(() => {
    vi.mocked(action).mockClear();
  });

  async function editDescriptionAndSave(user: ReturnType<typeof userEvent.setup>) {
    await user.clear(screen.getByLabelText(/Description/));
    await user.type(screen.getByLabelText(/Description/), "Groceries and fuel");
    await user.click(screen.getByRole("button", { name: save }));
    await screen.findByText(
      "Related account must be different from the primary account"
    );
  }

  it("keeps the typed description", async () => {
    vi.mocked(action).mockResolvedValueOnce(refusal);
    const user = userEvent.setup();
    renderRow(mode);

    await editDescriptionAndSave(user);

    expect(screen.getByLabelText(/Description/)).toHaveValue("Groceries and fuel");
  });

  it("posts every edited field when saved again", async () => {
    vi.mocked(action).mockResolvedValueOnce(refusal);
    const user = userEvent.setup();
    renderRow(mode);

    await user.click(screen.getByRole("button", { name: "April 19th, 2026" }));
    await user.click(await screen.findByRole("button", { name: /April 21st, 2026/ }));
    // The row's amount and pickers have no accessible name yet (Issue #661).
    const amount = document.querySelector('input[inputmode="decimal"]')!;
    await user.clear(amount);
    await user.type(amount, "-90.5");
    for (const [placeholder, option] of [
      ["Select account...", "Savings"],
      ["Select related account (optional)...", "Everyday"],
      ["Select type...", "Transfer"],
      ["Select category...", "Fuel"],
    ]) {
      await user.click(screen.getByPlaceholderText(placeholder));
      await user.click(await screen.findByRole("option", { name: option }));
    }
    await editDescriptionAndSave(user);
    await user.click(screen.getByRole("button", { name: save }));

    await vi.waitFor(() => expect(action).toHaveBeenCalledTimes(2));
    const fd = vi.mocked(action).mock.calls[1][1] as FormData;
    expect(Object.fromEntries(fd.entries())).toEqual({
      [idField]: "5",
      transactionDate: "2026-04-21",
      transactionDescription: "Groceries and fuel",
      amount: "-90.50",
      accountId: "2",
      relatedAccountId: "1",
      transactionTypeId: "4",
      transactionCategoryId: "10",
    });
  });
});
