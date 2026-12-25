import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { AccountForm } from "@/components/accounts/account-form";
import { createAccount, updateAccount } from "@/lib/actions/account";
import { hydrateAfterTyping, typeBeforeHydration } from "../../jsdom/hydrate-after-typing";

// Both actions reach next-auth through lib/auth/guard, which does not resolve
// under jsdom; the form's own contract is which action it picks and what it
// submits.
vi.mock("@/lib/actions/account", () => ({
  createAccount: vi.fn(async () => ({ success: false, errors: {}, message: "" })),
  updateAccount: vi.fn(async () => ({ success: false, errors: {}, message: "" })),
  deleteAccount: vi.fn(),
}));

const accountTypes = [
  { id: 1, name: "Checking", liquidityClass: "liquid" },
  { id: 2, name: "Property", liquidityClass: "illiquid" },
];

const existing = {
  accountId: 7,
  accountName: "Everyday",
  accountTypeId: 1,
  accountIdentifier: "1234",
  openedDate: "2026-01-01",
  closedDate: null,
  liquidityClass: null,
};

describe("AccountForm", () => {
  it("renders the create affordance when given no account", () => {
    render(<AccountForm accountTypes={accountTypes} />);
    expect(screen.getByRole("button", { name: "Create Account" })).toBeInTheDocument();
    expect(screen.getByLabelText(/Account Name/)).toHaveValue("");
  });

  it("renders the edit affordance and pre-fills when given an account", () => {
    render(<AccountForm accountTypes={accountTypes} account={existing} />);
    expect(screen.getByRole("button", { name: "Save Changes" })).toBeInTheDocument();
    expect(screen.getByLabelText(/Account Name/)).toHaveValue("Everyday");
    expect(screen.getByLabelText(/Account Identifier/)).toHaveValue("1234");
  });

  it("carries the account id only in edit mode", () => {
    const { container: create } = render(<AccountForm accountTypes={accountTypes} />);
    expect(create.querySelector('input[name="accountId"]')).toBeNull();

    const { container: edit } = render(
      <AccountForm accountTypes={accountTypes} account={existing} />
    );
    expect(edit.querySelector('input[name="accountId"]')).toHaveValue("7");
  });

  it("submits to createAccount, not updateAccount, in create mode", async () => {
    const user = userEvent.setup();
    render(<AccountForm accountTypes={accountTypes} defaultTypeId={1} />);

    await user.type(screen.getByLabelText(/Account Name/), "Savings");
    await user.click(screen.getByRole("button", { name: "Create Account" }));

    expect(createAccount).toHaveBeenCalledTimes(1);
    expect(updateAccount).not.toHaveBeenCalled();
    const fd = vi.mocked(createAccount).mock.calls[0][1] as FormData;
    expect(fd.get("accountName")).toBe("Savings");
    expect(fd.get("accountTypeId")).toBe("1");
  });

  it("submits to updateAccount in edit mode", async () => {
    const user = userEvent.setup();
    render(<AccountForm accountTypes={accountTypes} account={existing} />);

    await user.click(screen.getByRole("button", { name: "Save Changes" }));

    expect(updateAccount).toHaveBeenCalledTimes(1);
    expect(createAccount).not.toHaveBeenCalled();
  });

  it("preselects the default type it was handed", () => {
    const { container } = render(
      <AccountForm accountTypes={accountTypes} defaultTypeId={2} />
    );
    expect(container.querySelector('input[name="accountTypeId"]')).toHaveValue("2");
  });

  it("leaves the type unset when given neither an account nor a default", () => {
    const { container } = render(<AccountForm accountTypes={accountTypes} />);
    expect(container.querySelector('input[name="accountTypeId"]')).toHaveValue("");
  });

  // Classes only: jsdom evaluates no container queries. See the note in
  // transaction-form.test.tsx (Issue #145).
  it("stacks the Opened/Closed row until the form itself is wide enough for two", () => {
    const { container } = render(
      <AccountForm accountTypes={accountTypes} account={existing} />
    );
    expect(container.querySelector("form")).toHaveClass("@container");

    const row = container.querySelector('input[name="openedDate"]')?.closest(".grid");
    expect(row).toHaveClass("grid-cols-1", "@md:grid-cols-2");
    expect(row).not.toHaveClass("grid-cols-2");
  });

  it("leaves the lone Opened Date full-width when creating", () => {
    const { container } = render(<AccountForm accountTypes={accountTypes} />);
    expect(
      container.querySelector('input[name="openedDate"]')?.closest(".grid")
    ).toBeNull();
  });
});

// Issue #614. React resets a form's uncontrolled fields once its action
// finishes, refused or not, so a field kept only in the DOM went back to its
// saved value (or blank) while the fields around it kept the user's edits, and
// the next save posted the old value without a word.
describe("AccountForm after a refused save", () => {
  const tooLong = "x".repeat(51);
  const refusal = {
    success: false,
    errors: { accountIdentifier: ["Identifier must be 50 characters or fewer"] },
    message: "Validation failed",
  };

  beforeEach(() => {
    vi.mocked(createAccount).mockClear();
    vi.mocked(updateAccount).mockClear();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  async function typeNameAndIdentifier(
    user: ReturnType<typeof userEvent.setup>,
    name: string,
    identifier: string
  ) {
    await user.clear(screen.getByLabelText(/Account Name/));
    await user.type(screen.getByLabelText(/Account Name/), name);
    await user.clear(screen.getByLabelText(/Account Identifier/));
    await user.click(screen.getByLabelText(/Account Identifier/));
    await user.paste(identifier);
  }

  it("keeps the typed name and identifier on an account's edit page", async () => {
    vi.mocked(updateAccount).mockResolvedValueOnce(refusal);
    const user = userEvent.setup();
    render(<AccountForm accountTypes={accountTypes} account={existing} />);

    await typeNameAndIdentifier(user, "Household", tooLong);
    await user.click(screen.getByRole("button", { name: "Save Changes" }));

    expect(
      await screen.findByText("Identifier must be 50 characters or fewer")
    ).toBeInTheDocument();
    expect(screen.getByLabelText(/Account Name/)).toHaveValue("Household");
    expect(screen.getByLabelText(/Account Identifier/)).toHaveValue(tooLong);
  });

  it("keeps the typed name and identifier when creating an account", async () => {
    vi.mocked(createAccount).mockResolvedValueOnce(refusal);
    const user = userEvent.setup();
    render(<AccountForm accountTypes={accountTypes} defaultTypeId={1} />);

    await typeNameAndIdentifier(user, "Brokerage", tooLong);
    await user.click(screen.getByRole("button", { name: "Create Account" }));

    expect(
      await screen.findByText("Identifier must be 50 characters or fewer")
    ).toBeInTheDocument();
    expect(screen.getByLabelText(/Account Name/)).toHaveValue("Brokerage");
    expect(screen.getByLabelText(/Account Identifier/)).toHaveValue(tooLong);
  });

  it("posts every edited field when the corrected form is saved again", async () => {
    vi.mocked(updateAccount).mockResolvedValueOnce(refusal);
    const user = userEvent.setup();
    render(
      <AccountForm
        accountTypes={accountTypes}
        account={{ ...existing, closedDate: "2026-03-10" }}
      />
    );

    await typeNameAndIdentifier(user, "Household", tooLong);
    await user.click(screen.getByLabelText(/Account Type/));
    await user.click(await screen.findByRole("option", { name: "Property" }));
    await user.click(screen.getByLabelText("Liquidity"));
    await user.click(await screen.findByRole("option", { name: "Restricted" }));
    await user.click(screen.getByRole("button", { name: "January 1st, 2026" }));
    await user.click(await screen.findByRole("button", { name: /January 15th, 2026/ }));
    await user.click(screen.getByRole("button", { name: "March 10th, 2026" }));
    await user.click(await screen.findByRole("button", { name: /March 20th, 2026/ }));
    await user.click(screen.getByRole("button", { name: "Save Changes" }));
    await screen.findByText("Identifier must be 50 characters or fewer");

    await user.clear(screen.getByLabelText(/Account Identifier/));
    await user.type(screen.getByLabelText(/Account Identifier/), "5678");
    await user.click(screen.getByRole("button", { name: "Save Changes" }));

    await vi.waitFor(() => expect(updateAccount).toHaveBeenCalledTimes(2));
    const fd = vi.mocked(updateAccount).mock.calls[1][1] as FormData;
    expect(Object.fromEntries(fd.entries())).toEqual({
      accountId: "7",
      accountName: "Household",
      accountTypeId: "2",
      liquidityClass: "restricted",
      accountIdentifier: "5678",
      openedDate: "2026-01-15",
      closedDate: "2026-03-20",
    });
  });

  it("posts every field when a corrected new account is saved again", async () => {
    // The empty date picker opens on today's month.
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 3, 19) });
    vi.mocked(createAccount).mockResolvedValueOnce(refusal);
    const user = userEvent.setup();
    render(<AccountForm accountTypes={accountTypes} defaultTypeId={1} />);

    await typeNameAndIdentifier(user, "Brokerage", tooLong);
    await user.click(screen.getByLabelText(/Account Type/));
    await user.click(await screen.findByRole("option", { name: "Property" }));
    await user.click(screen.getByLabelText("Liquidity"));
    await user.click(await screen.findByRole("option", { name: "Restricted" }));
    await user.click(screen.getByRole("button", { name: "Pick a date" }));
    await user.click(await screen.findByRole("button", { name: /April 21st, 2026/ }));
    await user.type(screen.getByLabelText("Initial Balance"), "250.5");
    await user.click(screen.getByRole("button", { name: "Create Account" }));
    await screen.findByText("Identifier must be 50 characters or fewer");

    await user.clear(screen.getByLabelText(/Account Identifier/));
    await user.type(screen.getByLabelText(/Account Identifier/), "5678");
    await user.click(screen.getByRole("button", { name: "Create Account" }));

    await vi.waitFor(() => expect(createAccount).toHaveBeenCalledTimes(2));
    const fd = vi.mocked(createAccount).mock.calls[1][1] as FormData;
    expect(Object.fromEntries(fd.entries())).toEqual({
      accountName: "Brokerage",
      accountTypeId: "2",
      liquidityClass: "restricted",
      accountIdentifier: "5678",
      openedDate: "2026-04-21",
      initialBalance: "250.50",
    });
  });
});

// The other half of Issue #614: React never hears about text typed before it
// hydrates, so a field that is state has to pick it up, or the next re-render
// puts the saved value back.
describe("AccountForm typed in before it hydrates", () => {
  beforeEach(() => {
    vi.mocked(createAccount).mockClear();
    vi.mocked(updateAccount).mockClear();
  });

  const early = { "#accountName": "Household", "#accountIdentifier": "5678" };

  it("keeps and posts the name and identifier on an account's edit page", async () => {
    const user = userEvent.setup();
    hydrateAfterTyping(<AccountForm accountTypes={accountTypes} account={existing} />, early);

    // Changing another field re-renders the form.
    await user.click(screen.getByLabelText("Liquidity"));
    await user.click(await screen.findByRole("option", { name: "Restricted" }));
    expect(screen.getByLabelText(/Account Name/)).toHaveValue("Household");
    expect(screen.getByLabelText(/Account Identifier/)).toHaveValue("5678");

    await user.click(screen.getByRole("button", { name: "Save Changes" }));
    await vi.waitFor(() => expect(updateAccount).toHaveBeenCalledTimes(1));
    const fd = vi.mocked(updateAccount).mock.calls[0][1] as FormData;
    expect(Object.fromEntries(fd.entries())).toEqual({
      accountId: "7",
      accountName: "Household",
      accountTypeId: "1",
      liquidityClass: "restricted",
      accountIdentifier: "5678",
      openedDate: "2026-01-01",
      closedDate: "",
    });
  });

  it("keeps and posts them when creating an account", async () => {
    const user = userEvent.setup();
    hydrateAfterTyping(<AccountForm accountTypes={accountTypes} defaultTypeId={1} />, {
      ...early,
      "#initialBalance": "250",
    });

    await user.click(screen.getByLabelText("Liquidity"));
    await user.click(await screen.findByRole("option", { name: "Restricted" }));
    expect(screen.getByLabelText(/Account Name/)).toHaveValue("Household");
    expect(screen.getByLabelText(/Account Identifier/)).toHaveValue("5678");
    expect(screen.getByLabelText("Initial Balance")).toHaveValue("250");

    await user.click(screen.getByRole("button", { name: "Create Account" }));
    await vi.waitFor(() => expect(createAccount).toHaveBeenCalledTimes(1));
    const fd = vi.mocked(createAccount).mock.calls[0][1] as FormData;
    expect(Object.fromEntries(fd.entries())).toEqual({
      accountName: "Household",
      accountTypeId: "1",
      liquidityClass: "restricted",
      accountIdentifier: "5678",
      openedDate: "",
      initialBalance: "250",
    });
  });

  // Issue #625. Dropped, it created the account with no balance and no message.
  it("posts an initial balance it can't read as typed, for the action to refuse", async () => {
    const user = userEvent.setup();
    hydrateAfterTyping(<AccountForm accountTypes={accountTypes} defaultTypeId={1} />, {
      ...early,
      "#initialBalance": "10k",
    });

    await user.click(screen.getByRole("button", { name: "Create Account" }));
    await vi.waitFor(() => expect(createAccount).toHaveBeenCalledTimes(1));
    const fd = vi.mocked(createAccount).mock.calls[0][1] as FormData;
    expect(fd.getAll("initialBalance")).toEqual(["10k"]);
  });

  // The server's form works without JavaScript, so it can be submitted before
  // it hydrates, when a hidden copy of the field would still be empty.
  it("posts the initial balance when submitted before it hydrates", () => {
    const container = typeBeforeHydration(
      <AccountForm accountTypes={accountTypes} defaultTypeId={1} />,
      { ...early, "#initialBalance": "250" }
    );
    const fd = new FormData(container.querySelector("form")!);
    expect(fd.getAll("initialBalance")).toEqual(["250"]);
  });
});
