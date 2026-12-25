import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { TransactionForm } from "@/components/transactions/transaction-form";
import { hydrateAfterTyping, typeBeforeHydration } from "../../jsdom/hydrate-after-typing";
import { submitTransaction } from "@/lib/actions/transaction";

vi.mock("@/lib/actions/transaction", () => ({
  submitTransaction: vi.fn(async () => ({
    success: false,
    errors: {},
    message: "",
  })),
  updateTransaction: vi.fn(),
  deleteTransaction: vi.fn(),
}));

const toastSuccess = vi.fn();
const toastError = vi.fn();
vi.mock("sonner", () => ({
  toast: {
    success: (m: string) => toastSuccess(m),
    error: (m: string) => toastError(m),
  },
}));

const props = {
  accounts: [
    { id: 1, name: "Everyday" },
    { id: 2, name: "Savings" },
  ],
  types: [{ id: 3, name: "Expense" }],
  categories: [{ id: 9, name: "Food" }],
};

describe("TransactionForm", () => {
  it("renders the required description and amount fields", () => {
    render(<TransactionForm {...props} />);
    expect(screen.getByLabelText(/Description/)).toBeInTheDocument();
    expect(screen.getByLabelText(/Amount/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Submit" })).toBeInTheDocument();
  });

  it("defaults the transaction date to today rather than leaving it blank", () => {
    const { container } = render(<TransactionForm {...props} />);
    const now = new Date();
    const expected = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
    expect(container.querySelector('input[name="transactionDate"]')).toHaveValue(
      expected
    );
  });

  it("submits the entered description to the action", async () => {
    const user = userEvent.setup();
    render(<TransactionForm {...props} />);

    await user.type(screen.getByLabelText(/Description/), "Groceries");
    await user.click(screen.getByRole("button", { name: "Submit" }));

    expect(submitTransaction).toHaveBeenCalledTimes(1);
    const fd = vi.mocked(submitTransaction).mock.calls[0][1] as FormData;
    expect(fd.get("transactionDescription")).toBe("Groceries");
  });

  it("has a field to post for every custom control the action needs", () => {
    const { container } = render(<TransactionForm {...props} />);
    for (const name of [
      "transactionDate",
      "amount",
      "accountId",
      "relatedAccountId",
      "transactionTypeId",
      "transactionCategoryId",
    ]) {
      expect(container.querySelector(`input[name="${name}"]`)).toBeInTheDocument();
    }
  });

  // jsdom has no layout engine and evaluates neither media nor container
  // queries, so this can only pin the classes; the stacking itself was checked
  // in a browser (Issue #145). toHaveClass rather than className.toContain:
  // "@md:grid-cols-2" contains "grid-cols-2", so a substring check could not
  // tell the fix from the bug.
  it("stacks its two-up rows until the form itself is wide enough for two", () => {
    const { container } = render(<TransactionForm {...props} />);
    expect(container.querySelector("form")).toHaveClass("@container");

    for (const field of ["#amount", "#transactionTypeId"]) {
      const row = container.querySelector(field)?.closest(".grid");
      expect(row).toHaveClass("grid-cols-1", "@md:grid-cols-2");
      expect(row).not.toHaveClass("grid-cols-2");
    }
  });

  it("shows no error region before a submission", () => {
    render(<TransactionForm {...props} />);
    expect(toastError).not.toHaveBeenCalled();
  });

  it("surfaces a failed submission as an error toast", async () => {
    vi.mocked(submitTransaction).mockResolvedValueOnce({
      success: false,
      errors: {},
      message: "Amount is required",
    });
    const user = userEvent.setup();
    render(<TransactionForm {...props} />);

    await user.type(screen.getByLabelText(/Description/), "Groceries");
    await user.click(screen.getByRole("button", { name: "Submit" }));

    await vi.waitFor(() =>
      expect(toastError).toHaveBeenCalledWith("Amount is required")
    );
  });

  it("confirms a successful submission with a success toast", async () => {
    vi.mocked(submitTransaction).mockResolvedValueOnce({
      success: true,
      errors: {},
      message: "Transaction added",
    });
    const user = userEvent.setup();
    render(<TransactionForm {...props} />);

    await user.type(screen.getByLabelText(/Description/), "Groceries");
    await user.click(screen.getByRole("button", { name: "Submit" }));

    await vi.waitFor(() =>
      expect(toastSuccess).toHaveBeenCalledWith("Transaction added")
    );
  });
});

// Issue #614. React resets a form's uncontrolled fields once its action
// finishes, refused or not, so a description kept only in the DOM was cleared
// by a refusal while the other fields kept the user's entries.
describe("TransactionForm after a save", () => {
  beforeEach(() => {
    vi.mocked(submitTransaction).mockClear();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("keeps the typed description after a refusal, and posts every field when saved again", async () => {
    // The form starts on today, so the day to pick has to be a different one.
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 3, 19) });
    vi.mocked(submitTransaction).mockResolvedValueOnce({
      success: false,
      errors: { accountId: ["Account is required"] },
      message: "Validation failed",
    });
    const user = userEvent.setup();
    render(<TransactionForm {...props} />);

    await user.type(screen.getByLabelText(/Description/), "Groceries");
    await user.click(screen.getByRole("button", { name: "April 19th, 2026" }));
    await user.click(await screen.findByRole("button", { name: /April 21st, 2026/ }));
    await user.type(screen.getByLabelText(/Amount/), "-90.5");
    for (const [label, option] of [
      ["Account *", "Savings"],
      ["Related Account", "Everyday"],
      ["Transaction Type *", "Expense"],
      ["Category *", "Food"],
    ]) {
      await user.click(screen.getByLabelText(label));
      await user.click(await screen.findByRole("option", { name: option }));
    }
    await user.click(screen.getByRole("button", { name: "Submit" }));
    expect(await screen.findByText("Account is required")).toBeInTheDocument();
    expect(screen.getByLabelText(/Description/)).toHaveValue("Groceries");

    await user.click(screen.getByRole("button", { name: "Submit" }));
    await vi.waitFor(() => expect(submitTransaction).toHaveBeenCalledTimes(2));
    const fd = vi.mocked(submitTransaction).mock.calls[1][1] as FormData;
    expect(Object.fromEntries(fd.entries())).toEqual({
      transactionDescription: "Groceries",
      transactionDate: "2026-04-21",
      amount: "-90.50",
      accountId: "2",
      relatedAccountId: "1",
      transactionTypeId: "3",
      transactionCategoryId: "9",
    });
  });

  it("clears the description and amount after a successful save", async () => {
    vi.mocked(submitTransaction).mockResolvedValueOnce({
      success: true,
      errors: {},
      message: "Transaction created successfully",
    });
    const user = userEvent.setup();
    render(<TransactionForm {...props} />);

    await user.type(screen.getByLabelText(/Description/), "Groceries");
    await user.type(screen.getByLabelText(/Amount/), "-90.5");
    await user.click(screen.getByRole("button", { name: "Submit" }));

    await vi.waitFor(() =>
      expect(toastSuccess).toHaveBeenCalledWith("Transaction created successfully")
    );
    // The toast fires in the effect that clears them, before the re-render.
    await vi.waitFor(() => {
      expect(screen.getByLabelText(/Description/)).toHaveValue("");
      expect(screen.getByLabelText(/Amount/)).toHaveValue("");
    });
  });
});

// The other half of Issue #614: see the same block in account-form.test.tsx.
describe("TransactionForm typed in before it hydrates", () => {
  it("keeps and posts the description and amount", async () => {
    vi.mocked(submitTransaction).mockClear();
    const user = userEvent.setup();
    hydrateAfterTyping(<TransactionForm {...props} />, {
      "#transactionDescription": "Groceries",
      "#amount": "-90.5",
    });

    // Changing another field re-renders the form.
    await user.click(screen.getByLabelText("Account *"));
    await user.click(await screen.findByRole("option", { name: "Savings" }));
    expect(screen.getByLabelText(/Description/)).toHaveValue("Groceries");
    expect(screen.getByLabelText(/Amount/)).toHaveValue("-90.5");

    await user.click(screen.getByRole("button", { name: "Submit" }));
    await vi.waitFor(() => expect(submitTransaction).toHaveBeenCalledTimes(1));
    const fd = vi.mocked(submitTransaction).mock.calls[0][1] as FormData;
    expect(fd.get("transactionDescription")).toBe("Groceries");
    expect(fd.getAll("amount")).toEqual(["-90.5"]);
  });

  it("rewrites an amount the user is still in, when they leave it", async () => {
    const user = userEvent.setup();
    hydrateAfterTyping(<TransactionForm {...props} />, { "#amount": "$1,234.5" });

    await user.click(screen.getByLabelText(/Amount/));
    await user.tab();
    expect(screen.getByLabelText(/Amount/)).toHaveValue("1234.50");
  });

  // See the same case in account-form.test.tsx (Issue #625).
  it("posts the amount when submitted before it hydrates", () => {
    const container = typeBeforeHydration(<TransactionForm {...props} />, { "#amount": "-90.5" });
    const fd = new FormData(container.querySelector("form")!);
    expect(fd.getAll("amount")).toEqual(["-90.5"]);
  });
});
