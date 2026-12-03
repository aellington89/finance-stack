import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { AccountForm } from "@/components/accounts/account-form";
import { createAccount, updateAccount } from "@/lib/actions/account";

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

  // Issue #526: Base UI's SelectValue prints the raw value unless the Select
  // is given its items, so the closed trigger read "inherit" or "semi_liquid".
  it("shows Inherit from type, not the sentinel, in the closed Liquidity select", () => {
    const { container } = render(<AccountForm accountTypes={accountTypes} />);
    const trigger = screen.getByLabelText("Liquidity");
    expect(trigger).toHaveTextContent("Inherit from type");
    expect(trigger).not.toHaveTextContent("inherit");
    expect(container.querySelector('input[name="liquidityClass"]')).toHaveValue("");
  });

  it("shows an account's own class by its label", () => {
    const { container } = render(
      <AccountForm
        accountTypes={accountTypes}
        account={{ ...existing, liquidityClass: "semi_liquid" }}
      />
    );
    expect(screen.getByLabelText("Liquidity")).toHaveTextContent("Semi-liquid");
    expect(container.querySelector('input[name="liquidityClass"]')).toHaveValue(
      "semi_liquid"
    );
  });

  it("shows the label of a newly chosen class and submits its value", async () => {
    const user = userEvent.setup();
    const { container } = render(<AccountForm accountTypes={accountTypes} />);

    await user.click(screen.getByLabelText("Liquidity"));
    await user.click(await screen.findByRole("option", { name: "Illiquid" }));

    expect(screen.getByLabelText("Liquidity")).toHaveTextContent("Illiquid");
    expect(container.querySelector('input[name="liquidityClass"]')).toHaveValue(
      "illiquid"
    );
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
