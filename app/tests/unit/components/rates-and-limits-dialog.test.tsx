import { describe, it, expect, vi, beforeEach } from "vitest";
import type { ComponentProps } from "react";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { RatesAndLimitsDialog } from "@/components/accounts/rates-and-limits-dialog";
import type { ActionState } from "@/lib/actions/utils";
import type { LiabilityTermsChange } from "@/lib/queries/liability-terms";

// Issue #608: the dialog that adds or edits one dated change to a
// liability's APR and credit limit, rendered on its own. All figures synthetic.

const toastSuccess = vi.fn();
const toastError = vi.fn();
vi.mock("sonner", () => ({
  toast: {
    success: (m: string) => toastSuccess(m),
    error: (m: string) => toastError(m),
  },
}));

type Action = (prev: ActionState, formData: FormData) => Promise<ActionState>;

const ok = () => vi.fn<Action>(async () => ({ success: true, errors: {}, message: "Rate change saved" }));
const refuse = (message: string, errors: Record<string, string[]> = {}) =>
  vi.fn<Action>(async () => ({ success: false, errors, message }));

const change: LiabilityTermsChange = {
  accountTermId: 42,
  effectiveOn: "2020-05-09",
  apr: 21.99,
  creditLimit: 5000,
};

function renderDialog(props: Partial<ComponentProps<typeof RatesAndLimitsDialog>> = {}) {
  const onOpenChange = vi.fn();
  const action = props.action ?? ok();
  const dialog = (more: typeof props = {}) => (
    <RatesAndLimitsDialog
      open
      onOpenChange={onOpenChange}
      action={action}
      accountId={7}
      openedDate="2019-04-02"
      lastDate="2026-12-21"
      history={[]}
      {...props}
      {...more}
    />
  );
  const { rerender } = render(dialog());
  return { onOpenChange, action: vi.mocked(action), rerender: (more: typeof props) => rerender(dialog(more)) };
}

/** The posted form, as an object. A field posted twice fails here, since an object would keep one. */
function posted(action: ReturnType<typeof vi.fn<Action>>, call = 0) {
  const entries = [...action.mock.calls[call][1].entries()];
  const keys = entries.map(([key]) => key);
  expect(new Set(keys).size).toBe(keys.length);
  return Object.fromEntries(entries);
}

/** Clears a field and types `text` into it, unless `text` is empty. */
async function retype(user: ReturnType<typeof userEvent.setup>, field: HTMLElement, text: string) {
  await user.clear(field);
  if (text) await user.type(field, text);
}

beforeEach(() => {
  toastSuccess.mockClear();
  toastError.mockClear();
});

describe("RatesAndLimitsDialog", () => {
  it("adds a change, posting every field and no loadedTermId (AC3)", async () => {
    const user = userEvent.setup();
    const { action } = renderDialog();
    const dialog = await screen.findByRole("dialog", { name: "Add a change" });

    expect(dialog).toHaveAccessibleDescription(
      "The APR and credit limit from a date on. They apply until the next change."
    );
    expect(within(dialog).getByRole("form", { name: "Add a change" })).toBeInTheDocument();
    const date = within(dialog).getByLabelText("Effective from *");
    expect(date).toHaveValue("2026-12-21");
    expect(within(dialog).getByLabelText("APR (%)")).toHaveValue("");
    expect(within(dialog).getByLabelText("Credit limit")).toHaveValue("");
    // Empty is not set, and a limit of 0 is refused, so no "0.00" hint.
    expect(within(dialog).getByLabelText("Credit limit")).not.toHaveAttribute("placeholder", "0.00");

    await retype(user, date, "2024-02-14");
    await user.type(within(dialog).getByLabelText("APR (%)"), "19.49");
    await user.type(within(dialog).getByLabelText("Credit limit"), "7500");
    await user.click(within(dialog).getByRole("button", { name: "Add" }));

    await waitFor(() => expect(action).toHaveBeenCalledTimes(1));
    // The limit is rewritten as it loses focus. An empty loadedTermId would be
    // refused, so a new change posts none.
    expect(posted(action)).toEqual({
      accountId: "7",
      effectiveOn: "2024-02-14",
      apr: "19.49",
      creditLimit: "7500.00",
    });
  });

  it.each([
    ["an APR alone", "APR (%)", "19.49", { apr: "19.49", creditLimit: "" }],
    ["a credit limit alone", "Credit limit", "7500", { apr: "", creditLimit: "7500.00" }],
  ])("posts %s, the other empty (AC3)", async (_, label, text, values) => {
    const user = userEvent.setup();
    const { action } = renderDialog();
    const dialog = await screen.findByRole("dialog", { name: "Add a change" });

    await user.type(within(dialog).getByLabelText(label), text);
    await user.click(within(dialog).getByRole("button", { name: "Add" }));

    await waitFor(() => expect(action).toHaveBeenCalledTimes(1));
    expect(posted(action)).toEqual({ accountId: "7", effectiveOn: "2026-12-21", ...values });
  });

  it.each([
    ["an amount without its $ and commas", "$7,500", "7500.00"],
    // Dropping the comma would save 750050 (Issue #624).
    ["an amount it can't read as typed", "7500,50", "7500,50"],
    // Posted as "", it would save as not set.
    ["a $ with no digit as typed", "$", "$"],
    ["spaces alone as not set", "  ", ""],
  ])("posts %s, for a limit submitted with Enter (AC3, AC5)", async (_, text, value) => {
    const user = userEvent.setup();
    const { action } = renderDialog({ change });
    const dialog = await screen.findByRole("dialog", { name: "Edit change" });

    // Enter submits before the field's blur rewrites it.
    await retype(user, within(dialog).getByLabelText("Credit limit"), `${text}{Enter}`);

    await waitFor(() => expect(action).toHaveBeenCalledTimes(1));
    expect(posted(action).creditLimit).toBe(value);
  });

  it.each([
    ["an opened date", "2019-04-02", "2019-04-02"],
    ["no opened date", null, null],
  ])("bounds the picker with %s (AC3)", async (_, openedDate, min) => {
    renderDialog({ openedDate, lastDate: "2025-08-31" });
    const date = within(await screen.findByRole("dialog")).getByLabelText("Effective from *");

    expect(date).toHaveAttribute("type", "date");
    expect(date).toHaveValue("2025-08-31");
    expect(date).toHaveAttribute("max", "2025-08-31");
    if (min === null) expect(date).not.toHaveAttribute("min");
    else expect(date).toHaveAttribute("min", min);
  });

  it("leaves a date outside the picker's bounds to the action (AC3)", async () => {
    const user = userEvent.setup();
    const { action } = renderDialog();
    const dialog = await screen.findByRole("dialog", { name: "Add a change" });

    await retype(user, within(dialog).getByLabelText("Effective from *"), "2027-03-01");
    await user.type(within(dialog).getByLabelText("APR (%)"), "19.49");
    await user.click(within(dialog).getByRole("button", { name: "Add" }));

    await waitFor(() => expect(action).toHaveBeenCalledTimes(1));
    expect(posted(action).effectiveOn).toBe("2027-03-01");
  });

  it("reads Saving... and is disabled while the save runs (AC3)", async () => {
    const user = userEvent.setup();
    let finish: (state: ActionState) => void = () => {};
    const action = vi.fn<Action>(() => new Promise((resolve) => (finish = resolve)));
    renderDialog({ action });
    const dialog = await screen.findByRole("dialog", { name: "Add a change" });

    await user.click(within(dialog).getByRole("button", { name: "Add" }));
    const saving = await within(dialog).findByRole("button", { name: "Saving..." });
    expect(saving).toBeDisabled();

    finish({ success: false, errors: {}, message: "Enter an APR or a credit limit." });
    expect(await within(dialog).findByRole("button", { name: "Add" })).toBeEnabled();
  });

  it("edits a change, prefilled from its row, posting every field with loadedTermId (AC5)", async () => {
    const user = userEvent.setup();
    const { action } = renderDialog({ change });
    const dialog = await screen.findByRole("dialog", { name: "Edit change" });

    expect(within(dialog).getByRole("form", { name: "Edit change" })).toBeInTheDocument();
    const date = within(dialog).getByLabelText("Effective from *");
    const apr = within(dialog).getByLabelText("APR (%)");
    const limit = within(dialog).getByLabelText("Credit limit");
    expect(date).toHaveValue("2020-05-09");
    expect(apr).toHaveValue("21.99");
    expect(limit).toHaveValue("5000.00");

    await retype(user, date, "2020-06-01");
    await retype(user, apr, "24.24");
    await retype(user, limit, "6200.5");
    await user.click(within(dialog).getByRole("button", { name: "Save Changes" }));

    await waitFor(() => expect(action).toHaveBeenCalledTimes(1));
    expect(posted(action)).toEqual({
      accountId: "7",
      loadedTermId: "42",
      effectiveOn: "2020-06-01",
      apr: "24.24",
      creditLimit: "6200.50",
    });
  });

  it("prefills a value that isn't set as empty, and a 0% APR as 0 (AC5)", async () => {
    renderDialog({ change: { ...change, apr: 0, creditLimit: null } });
    const dialog = await screen.findByRole("dialog", { name: "Edit change" });

    expect(within(dialog).getByLabelText("APR (%)")).toHaveValue("0");
    expect(within(dialog).getByLabelText("Credit limit")).toHaveValue("");
  });

  it("shows a refusal no field shows in the dialog, keeping what was typed (AC6)", async () => {
    const user = userEvent.setup();
    const message = "There's already a change on 2024-02-14. Edit that one instead.";
    const { action, onOpenChange } = renderDialog({ action: refuse(message) });
    const dialog = await screen.findByRole("dialog", { name: "Add a change" });

    await retype(user, within(dialog).getByLabelText("Effective from *"), "2024-02-14");
    await user.type(within(dialog).getByLabelText("APR (%)"), "19.49");
    await user.type(within(dialog).getByLabelText("Credit limit"), "7500");
    await user.click(within(dialog).getByRole("button", { name: "Add" }));

    expect(await within(dialog).findByRole("alert")).toHaveTextContent(message);
    expect(toastError).toHaveBeenCalledTimes(1);
    expect(toastError).toHaveBeenCalledWith(message);
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(within(dialog).getByLabelText("Effective from *")).toHaveValue("2024-02-14");
    expect(within(dialog).getByLabelText("APR (%)")).toHaveValue("19.49");
    expect(within(dialog).getByLabelText("Credit limit")).toHaveValue("7500.00");

    // A second save posts the same values.
    await user.click(within(dialog).getByRole("button", { name: "Add" }));
    await waitFor(() => expect(action).toHaveBeenCalledTimes(2));
    expect(posted(action, 1)).toEqual(posted(action, 0));
  });

  it("shows a date refusal under Effective from, not in an alert (AC6)", async () => {
    const user = userEvent.setup();
    const message = "Effective from must be from 2019-04-02 through 2026-12-21.";
    renderDialog({ action: refuse(message, { effectiveOn: [message] }) });
    const dialog = await screen.findByRole("dialog", { name: "Add a change" });

    await user.click(within(dialog).getByRole("button", { name: "Add" }));

    expect(await within(dialog).findByText(message)).toBeInTheDocument();
    const date = within(dialog).getByLabelText("Effective from *");
    expect(date).toHaveAttribute("aria-invalid", "true");
    expect(date).toHaveAccessibleDescription(message);
    expect(within(dialog).queryByRole("alert")).not.toBeInTheDocument();
  });

  it.each([
    ["APR (%)", "apr", "21,99", "21,99", "APR must be between 0 and 100, with at most 3 decimal places"],
    // Rewritten as it loses focus.
    ["Credit limit", "creditLimit", "0", "0.00", "Credit limit must be a positive dollar amount (e.g. 5000 or 7500.50)"],
  ])("posts a refused %s, not as not set, and keeps it under its error (AC6)", async (label, name, text, value, message) => {
    const user = userEvent.setup();
    const { action } = renderDialog({ action: refuse("Validation failed", { [name]: [message] }) });
    const dialog = await screen.findByRole("dialog", { name: "Add a change" });

    const field = within(dialog).getByLabelText(label);
    expect(field).not.toHaveAttribute("type", "number");
    await user.type(field, text);
    await user.click(within(dialog).getByRole("button", { name: "Add" }));

    await waitFor(() => expect(action).toHaveBeenCalledTimes(1));
    expect(posted(action)[name]).toBe(value);
    expect(await within(dialog).findByText(message)).toBeInTheDocument();
    expect(field).toHaveValue(value);
    expect(field).toHaveAttribute("aria-invalid", "true");
    expect(field).toHaveAccessibleDescription(message);
    expect(within(dialog).queryByRole("alert")).not.toBeInTheDocument();
  });

  it("saves the change it opened on, even once the row is gone from its props (AC6)", async () => {
    const user = userEvent.setup();
    const message = "This change was removed. Reload to see the current history.";
    const { action, rerender } = renderDialog({ change, action: refuse(message) });
    const dialog = await screen.findByRole("dialog", { name: "Edit change" });

    await user.click(within(dialog).getByRole("button", { name: "Save Changes" }));
    await within(dialog).findByRole("alert");

    // The refusal's refresh drops the row, and a later date bound comes with it.
    rerender({ change: undefined, lastDate: "2026-12-22" });
    expect(screen.getByRole("dialog", { name: "Edit change" })).toBeInTheDocument();
    expect(within(dialog).getByLabelText("Effective from *")).toHaveAttribute("max", "2026-12-21");
    await user.click(within(dialog).getByRole("button", { name: "Save Changes" }));

    await waitFor(() => expect(action).toHaveBeenCalledTimes(2));
    expect(posted(action, 1).loadedTermId).toBe("42");
  });

  it("closes on success, toasting once", async () => {
    const user = userEvent.setup();
    const { onOpenChange } = renderDialog({ change });
    const dialog = await screen.findByRole("dialog", { name: "Edit change" });

    await retype(user, within(dialog).getByLabelText("APR (%)"), "24.24");
    await user.click(within(dialog).getByRole("button", { name: "Save Changes" }));

    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(toastSuccess).toHaveBeenCalledTimes(1);
    expect(toastSuccess).toHaveBeenCalledWith("Rate change saved");
  });
});

describe("RatesAndLimitsDialog's prefill (AC4)", () => {
  // Newest first. The first change set no limit.
  const history: LiabilityTermsChange[] = [
    { accountTermId: 13, effectiveOn: "2020-08-14", apr: 24.125, creditLimit: 7500.5 },
    { accountTermId: 12, effectiveOn: "2020-05-09", apr: 21.99, creditLimit: 5000 },
    { accountTermId: 11, effectiveOn: "2019-06-03", apr: 19.49, creditLimit: null },
  ];

  async function openDialog(props: Parameters<typeof renderDialog>[0] = {}) {
    const user = userEvent.setup();
    const rendered = renderDialog({ history, ...props });
    const dialog = within(await screen.findByRole("dialog"));
    const date = dialog.getByLabelText("Effective from *");
    const apr = dialog.getByLabelText("APR (%)");
    const limit = dialog.getByLabelText("Credit limit");
    return {
      ...rendered,
      user,
      dialog,
      apr,
      limit,
      // One change event, as a browser's date input sends for each edit of its parts.
      setDate: (value: string) => fireEvent.change(date, { target: { value } }),
      expectValues: (aprValue: string, limitValue: string) => {
        expect(apr).toHaveValue(aprValue);
        expect(limit).toHaveValue(limitValue);
      },
    };
  }

  it.each([
    ["the newest change", "2026-12-21", "24.125", "7500.50"],
    ["an earlier one, on an account closed before the newest", "2020-07-20", "21.99", "5000.00"],
    ["one with no limit", "2019-09-12", "19.49", ""],
  ])("starts a new change from %s", async (_, lastDate, apr, limit) => {
    const { expectValues } = await openDialog({ lastDate });
    expectValues(apr, limit);
  });

  it("refills both untouched values on each new date", async () => {
    const { setDate, expectValues } = await openDialog();

    setDate("2020-06-20");
    expectValues("21.99", "5000.00");
    // Before the first change, nothing is in force.
    setDate("2019-06-02");
    expectValues("", "");
    setDate("2020-08-14");
    expectValues("24.125", "7500.50");
  });

  it.each([
    ["a typed APR", "APR (%)", "18.75", { apr: "18.75", creditLimit: "5000.00" }],
    ["a cleared APR", "APR (%)", "", { apr: "", creditLimit: "5000.00" }],
    ["a typed limit", "Credit limit", "6200", { apr: "21.99", creditLimit: "6200.00" }],
    ["a cleared limit", "Credit limit", "", { apr: "21.99", creditLimit: "" }],
    ["an APR typed back to its prefill", "APR (%)", "24.125", { apr: "24.125", creditLimit: "5000.00" }],
    ["a limit typed back to its prefill", "Credit limit", "7500.50", { apr: "21.99", creditLimit: "7500.50" }],
  ])("keeps %s and refills the other value", async (_, label, text, values) => {
    const { user, dialog, setDate, action } = await openDialog();

    await retype(user, dialog.getByLabelText(label), text);
    setDate("2020-06-20");
    await user.click(dialog.getByRole("button", { name: "Add" }));

    await waitFor(() => expect(action).toHaveBeenCalledTimes(1));
    expect(posted(action)).toEqual({ accountId: "7", effectiveOn: "2020-06-20", ...values });
  });

  it.each([
    ["APR", "APR (%)", "21.99", ["21.99", ""]],
    ["limit", "Credit limit", "5000", ["19.49", "5000.00"]],
  ])("keeps a typed %s that matches one date's on the date after it", async (_, label, text, [aprValue, limitValue]) => {
    const { user, dialog, setDate, expectValues } = await openDialog();

    await retype(user, dialog.getByLabelText(label), text);
    await user.tab();
    setDate("2020-06-20");
    expectValues("21.99", "5000.00");
    setDate("2019-09-12");
    expectValues(aprValue, limitValue);
  });

  it.each([
    ["the APR first", ["APR (%)", "Credit limit"]],
    ["the limit first", ["Credit limit", "APR (%)"]],
  ])("keeps both values typed, %s", async (_, labels) => {
    const { user, dialog, setDate, expectValues } = await openDialog();
    const text: Record<string, string> = { "APR (%)": "18.75", "Credit limit": "6200" };

    for (const label of labels) await retype(user, dialog.getByLabelText(label), text[label]);
    await user.tab();
    setDate("2020-06-20");
    expectValues("18.75", "6200.00");
  });

  // The text ends up unchanged, so React fires no onChange.
  it.each([
    ["an APR", "APR (%)", "24.125", ["24.125", "5000.00"]],
    ["a limit", "Credit limit", "7500.50", ["21.99", "7500.50"]],
  ])("keeps %s pasted over with the same value", async (_, label, text, [aprValue, limitValue]) => {
    const { user, dialog, setDate, expectValues } = await openDialog();
    const input = dialog.getByLabelText<HTMLInputElement>(label);

    await user.click(input);
    input.select();
    await user.paste(text);
    setDate("2020-06-20");
    expectValues(aprValue, limitValue);
  });

  it("doesn't take tabbing through Credit limit as typing", async () => {
    const { user, apr, limit, setDate, expectValues } = await openDialog();

    await user.click(apr);
    await user.tab();
    expect(limit).toHaveFocus();
    await user.tab();
    expect(limit).not.toHaveFocus();
    setDate("2020-06-20");
    expectValues("21.99", "5000.00");
  });

  it.each([
    ["an incomplete date", ""],
    ["a year part typed", "0202-06-20"],
  ])("changes nothing on %s, then refills on the complete one", async (_, partial) => {
    const { setDate, expectValues } = await openDialog();

    setDate(partial);
    expectValues("24.125", "7500.50");
    setDate("2020-06-20");
    expectValues("21.99", "5000.00");
  });

  it("never refills an edit", async () => {
    const { setDate, expectValues } = await openDialog({ change: history[0] });

    setDate("2020-06-20");
    expectValues("24.125", "7500.50");
  });

  it("refills from the history a refusal's refresh brings, on the next date only", async () => {
    const { user, dialog, setDate, expectValues, rerender } = await openDialog({ action: refuse("Already changed.") });
    await user.click(dialog.getByRole("button", { name: "Add" }));
    await dialog.findByRole("alert");

    rerender({
      history: [{ accountTermId: 15, effectiveOn: "2020-06-11", apr: 22.74, creditLimit: 5600 }, ...history.slice(1)],
    });
    expectValues("24.125", "7500.50");
    setDate("2020-06-20");
    expectValues("22.74", "5600.00");
  });
});
