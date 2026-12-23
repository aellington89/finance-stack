import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { useCallback, useState, type ComponentProps } from "react";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { RatesAndLimitsCard } from "@/components/accounts/rates-and-limits-card";
import type { ActionState } from "@/lib/actions/utils";
import type { LiabilityTerms, LiabilityTermsChange } from "@/lib/queries/liability-terms";

// Issue #608. All figures synthetic.

const toastError = vi.fn();
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: (m: string) => toastError(m) } }));

const EMPTY_TEXT = "No rates or limits yet. Add the APR and, for a card or line of credit, its limit.";

type CardProps = ComponentProps<typeof RatesAndLimitsCard>;

const SAVED: ActionState = { success: true, errors: {}, message: "Rate change saved" };
const REFUSED: ActionState = { success: false, errors: {}, message: "This change was removed." };

// The day the page read, and the instant it ends; the tests run an hour before
// it unless they move the clock.
const TODAY_ENDS_AT = Date.UTC(2026, 11, 22);

const NO_TERMS: LiabilityTerms = { inForce: null, history: [] };

const PAGE: Omit<CardProps, "saveAction" | "deleteAction"> = {
  accountId: 7,
  openedDate: "2019-04-02",
  closedDate: null,
  today: "2026-12-21",
  todayEndsAt: TODAY_ENDS_AT,
  terms: NO_TERMS,
};

/** The card on its page: an action's result arrives with the props its refresh brings, as Next commits them. */
function Page({ saveAction, deleteAction, refreshed, ...props }: CardProps & { refreshed: Partial<CardProps> }) {
  const [fresh, setFresh] = useState<Partial<CardProps>>({});
  const save = useCallback<CardProps["saveAction"]>(
    (prev, formData) => {
      setFresh(refreshed);
      return saveAction(prev, formData);
    },
    [saveAction, refreshed]
  );
  const remove = useCallback<CardProps["deleteAction"]>(
    (prev, formData) => {
      setFresh(refreshed);
      return deleteAction(prev, formData);
    },
    [deleteAction, refreshed]
  );
  return <RatesAndLimitsCard {...props} {...fresh} saveAction={save} deleteAction={remove} />;
}

function renderPage(props: Partial<CardProps> = {}, result = SAVED, refreshed: Partial<CardProps> = {}) {
  // A new object each time, as a server action's reply is: React skips an identical state.
  const saveAction = vi.fn<CardProps["saveAction"]>(async () => ({ ...result }));
  const deleteAction = vi.fn<CardProps["deleteAction"]>(async () => ({ ...result }));
  const page = () => (
    <Page {...PAGE} {...props} saveAction={saveAction} deleteAction={deleteAction} refreshed={refreshed} />
  );
  const { rerender } = render(page());
  return { saveAction, deleteAction, rerender: () => rerender(page()) };
}

const renderCard = (terms: LiabilityTerms) => renderPage({ terms });

/** Each term in force, by its label, as the card writes it. */
const inForceShown = () =>
  screen
    .getAllByRole("term")
    .map((term, i) => [term.textContent, screen.getAllByRole("definition")[i].textContent]);

const rows = () =>
  within(screen.getByRole("list", { name: "Rate and limit changes" }))
    .getAllByRole("listitem")
    .map((row) => row.textContent);

describe("RatesAndLimitsCard", () => {
  it("shows the terms in force today, not the newest row's, and every change in the order given (AC1)", () => {
    renderCard({
      inForce: { apr: 21.99, creditLimit: 5000 },
      history: [
        { accountTermId: 12, effectiveOn: "2020-08-14", apr: 24.125, creditLimit: 7500.5 },
        { accountTermId: 10, effectiveOn: "2020-05-09", apr: 21.99, creditLimit: 5000 },
      ],
    });

    expect(screen.getByText("Rates and limits")).toBeInTheDocument();
    // getByRole matches a <ul>'s implicit role, so only the attribute shows
    // the role="list" Safari's VoiceOver needs.
    expect(screen.getByRole("list", { name: "Rate and limit changes" })).toHaveAttribute("role", "list");
    expect(inForceShown()).toEqual([
      ["APR", "21.99%"],
      ["Credit limit", "$5,000.00"],
    ]);
    expect(rows()).toEqual([
      "Aug 14, 2020APR 24.125% · Credit limit $7,500.50",
      "May 9, 2020APR 21.99% · Credit limit $5,000.00",
    ]);
    expect(screen.queryByText(EMPTY_TEXT)).not.toBeInTheDocument();
  });

  it('writes an empty value as "Not set", and an APR of 0 as a rate (AC1)', () => {
    renderCard({
      inForce: { apr: 0, creditLimit: null },
      history: [
        { accountTermId: 11, effectiveOn: "2020-08-14", apr: 0, creditLimit: null },
        { accountTermId: 10, effectiveOn: "2020-05-09", apr: null, creditLimit: 5000 },
      ],
    });

    expect(inForceShown()).toEqual([
      ["APR", "0%"],
      ["Credit limit", "Not set"],
    ]);
    expect(rows()).toEqual([
      "Aug 14, 2020APR 0% · Credit limit Not set",
      "May 9, 2020APR Not set · Credit limit $5,000.00",
    ]);
  });

  it.each([
    { when: "both values were cleared", inForce: { apr: null, creditLimit: null } },
    { when: "no change is in force yet", inForce: null },
  ])("keeps the history, with nothing set, when $when (AC1)", ({ inForce }) => {
    renderCard({
      inForce,
      history: [{ accountTermId: 10, effectiveOn: "2020-05-09", apr: null, creditLimit: null }],
    });

    expect(inForceShown()).toEqual([
      ["APR", "Not set"],
      ["Credit limit", "Not set"],
    ]);
    expect(rows()).toHaveLength(1);
    expect(screen.queryByText(EMPTY_TEXT)).not.toBeInTheDocument();
  });

  it("says there are none yet, in place of the terms and the list (AC2)", () => {
    renderCard({ inForce: null, history: [] });

    expect(screen.getByText(EMPTY_TEXT)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Add a change" })).toBeInTheDocument();
    expect(screen.queryByText("In force today")).not.toBeInTheDocument();
    expect(screen.queryByRole("term")).not.toBeInTheDocument();
    expect(screen.queryByRole("list")).not.toBeInTheDocument();
  });
});

const newest: LiabilityTermsChange = { accountTermId: 12, effectiveOn: "2020-08-14", apr: 24.125, creditLimit: 7500.5 };
const older: LiabilityTermsChange = { accountTermId: 10, effectiveOn: "2020-05-09", apr: 21.99, creditLimit: 5000 };
const termsOf = (...history: LiabilityTermsChange[]): LiabilityTerms => ({ inForce: history[0] ?? null, history });

const ADD = "Add a change";
const button = (name: string) => screen.getByRole("button", { name });
const posted = (action: { mock: { calls: Parameters<CardProps["saveAction"]>[] } }, call = 0) =>
  Object.fromEntries(action.mock.calls[call][1].entries());

describe("RatesAndLimitsCard's change dialog", () => {
  const EDIT_NEWEST = "Edit change from Aug 14, 2020";
  const EDIT_OLDER = "Edit change from May 9, 2020";

  /** Presses a button of the card and returns the dialog it opens. */
  async function open(user: ReturnType<typeof userEvent.setup>, name: string) {
    await user.click(button(name));
    return within(await screen.findByRole("dialog", { name: name === ADD ? "Add a change" : "Edit change" }));
  }

  beforeEach(() => {
    toastError.mockClear();
    const realNow = Date.now.bind(Date);
    const shift = realNow() - (TODAY_ENDS_AT - 3_600_000);
    vi.spyOn(Date, "now").mockImplementation(() => realNow() - shift);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("adds a change to the account from today, prefilled from the history (AC3)", async () => {
    const user = userEvent.setup();
    const { saveAction } = renderPage({ terms: termsOf(newest, older) });
    const dialog = await open(user, ADD);

    const date = dialog.getByLabelText("Effective from *");
    expect(date).toHaveAttribute("min", "2019-04-02");
    expect(date).toHaveAttribute("max", "2026-12-21");
    await user.click(dialog.getByRole("button", { name: "Add" }));

    await waitFor(() => expect(saveAction).toHaveBeenCalledTimes(1));
    expect(posted(saveAction)).toEqual({
      accountId: "7",
      effectiveOn: "2026-12-21",
      apr: "24.125",
      creditLimit: "7500.50",
    });
  });

  it.each([
    ["the closed date, on an account closed before today", { closedDate: "2025-08-31" }, -1, "2025-08-31"],
    ["the next day, once the day the page read has ended", {}, 60_000, "2026-12-22"],
  ])("starts a new change on %s (AC3)", async (_, props, sinceMidnight, date) => {
    vi.spyOn(Date, "now").mockReturnValue(TODAY_ENDS_AT + sinceMidnight);
    renderPage(props);
    const dialog = await open(userEvent.setup(), ADD);

    expect(dialog.getByLabelText("Effective from *")).toHaveValue(date);
    expect(dialog.getByLabelText("Effective from *")).toHaveAttribute("max", date);
  });

  it("edits the row whose button was pressed, posting every field (AC5)", async () => {
    const user = userEvent.setup();
    const { saveAction } = renderPage({ terms: termsOf(newest, older) });
    const dialog = await open(user, EDIT_OLDER);

    const fields = [
      ["Effective from *", "2020-05-09", "2020-06-01"],
      ["APR (%)", "21.99", "22.74"],
      ["Credit limit", "5000.00", "6200.50"],
    ];
    for (const [label, value, text] of fields) {
      const field = dialog.getByLabelText(label);
      expect(field).toHaveValue(value);
      await user.clear(field);
      await user.type(field, text);
    }
    await user.click(dialog.getByRole("button", { name: "Save Changes" }));

    await waitFor(() => expect(saveAction).toHaveBeenCalledTimes(1));
    expect(posted(saveAction)).toEqual({
      accountId: "7",
      loadedTermId: "10",
      effectiveOn: "2020-06-01",
      apr: "22.74",
      creditLimit: "6200.50",
    });
  });

  it("saves again to the change it opened on, once a refusal's refresh drops the row and brings a new day (AC6)", async () => {
    const user = userEvent.setup();
    const { saveAction, rerender } = renderPage({ terms: termsOf(newest, older) }, REFUSED, {
      terms: termsOf(newest),
      today: "2026-12-22",
      todayEndsAt: TODAY_ENDS_AT + 86_400_000,
    });
    const dialog = await open(user, EDIT_OLDER);
    await user.click(dialog.getByRole("button", { name: "Save Changes" }));
    expect(await dialog.findByRole("alert")).toHaveTextContent(REFUSED.message);
    expect(screen.queryByText("May 9, 2020")).not.toBeInTheDocument();

    // A later render of the page doesn't toast the refusal again.
    rerender();
    expect(toastError).toHaveBeenCalledTimes(1);

    expect(dialog.getByLabelText("Effective from *")).toHaveAttribute("max", "2026-12-21");
    await user.click(dialog.getByRole("button", { name: "Save Changes" }));
    await waitFor(() => expect(saveAction).toHaveBeenCalledTimes(2));
    expect(posted(saveAction, 1)).toEqual(posted(saveAction, 0));
    expect(posted(saveAction, 1).loadedTermId).toBe("10");
    await waitFor(() => expect(toastError).toHaveBeenCalledTimes(2));
  });

  // `result` is the save's, or null to cancel without one. A refused dialog is
  // then cancelled; a saved one closes itself.
  it.each([
    { when: "an add is cancelled", from: [newest], press: ADD, result: null, to: [newest], focus: ADD },
    { when: "the first change is added", from: [], press: ADD, result: SAVED, to: [older], focus: ADD },
    { when: "an edit is cancelled", from: [newest, older], press: EDIT_OLDER, result: null, to: [], focus: EDIT_OLDER },
    {
      when: "an edit's new date moves its row",
      from: [newest, older],
      press: EDIT_NEWEST,
      result: SAVED,
      to: [older, { ...newest, effectiveOn: "2020-03-17" }],
      focus: "Edit change from Mar 17, 2020",
    },
    {
      when: "a refused edit is closed with its row still there",
      from: [newest, older],
      press: EDIT_OLDER,
      result: REFUSED,
      to: [newest, older],
      focus: EDIT_OLDER,
    },
    {
      when: "a refused edit is closed with its row gone",
      from: [newest, older],
      press: EDIT_OLDER,
      result: REFUSED,
      to: [newest],
      focus: ADD,
    },
    {
      when: "a refused edit is closed with every row gone",
      from: [older],
      press: EDIT_OLDER,
      result: REFUSED,
      to: [],
      focus: ADD,
    },
  ])("focuses $focus when $when (AC6)", async ({ from, press, result, to, focus }) => {
    const user = userEvent.setup();
    renderPage({ terms: termsOf(...from) }, result ?? SAVED, { terms: termsOf(...to) });
    const dialog = await open(user, press);

    if (result) await user.click(dialog.getByRole("button", { name: /^(Add|Save Changes)$/ }));
    if (result === REFUSED) await dialog.findByRole("alert");
    if (!result?.success) await user.click(dialog.getByRole("button", { name: "Cancel" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await waitFor(() => expect(button(focus)).toHaveFocus());
  });

  // Safari's mouse click doesn't focus a button, so what had focus before the
  // dialog isn't always what opened it. fireEvent's click doesn't focus either.
  it("focuses the button that opened the dialog, not the one focused before it (AC6)", async () => {
    renderPage({ terms: termsOf(newest, older) });
    button(ADD).focus();
    fireEvent.click(button(EDIT_OLDER));
    const dialog = within(await screen.findByRole("dialog"));
    await userEvent.setup().click(dialog.getByRole("button", { name: "Cancel" }));

    await waitFor(() => expect(button(EDIT_OLDER)).toHaveFocus());
  });
});

describe("RatesAndLimitsCard's Delete (AC7)", () => {
  const DELETED: ActionState = { success: true, errors: {}, message: "Rate change deleted" };
  const DELETE_OLDER = "Delete change from May 9, 2020";

  /** Presses the older change's Delete and returns the dialog it opens. */
  async function open(user: ReturnType<typeof userEvent.setup>) {
    await user.click(button(DELETE_OLDER));
    return within(await screen.findByRole("dialog", { name: "Delete rate change" }));
  }

  beforeEach(() => {
    toastError.mockClear();
  });

  it("asks first, naming the change and what applies after it, then deletes only that one", async () => {
    const user = userEvent.setup();
    const { saveAction, deleteAction } = renderPage({ terms: termsOf(newest, older) }, DELETED, { terms: termsOf(newest) });
    const dialog = await open(user);

    expect(screen.getByRole("dialog")).toHaveTextContent(
      "Are you sure you want to delete the change from May 9, 2020? This action cannot be undone. " +
        "The change before it, if there is one, then applies from that date."
    );
    expect(deleteAction).not.toHaveBeenCalled();
    await user.click(dialog.getByRole("button", { name: "Delete" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(deleteAction).toHaveBeenCalledTimes(1);
    expect(posted(deleteAction)).toEqual({ accountTermId: "10" });
    expect(saveAction).not.toHaveBeenCalled();
    expect(rows()).toEqual(["Aug 14, 2020APR 24.125% · Credit limit $7,500.50"]);
  });

  it("stays open on a refusal, still on the change it opened on once the refresh drops its row", async () => {
    const user = userEvent.setup();
    const { deleteAction, rerender } = renderPage({ terms: termsOf(newest, older) }, REFUSED, { terms: termsOf(newest) });
    const dialog = await open(user);
    expect(screen.getByText("May 9, 2020")).toBeInTheDocument();
    await user.click(dialog.getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(toastError).toHaveBeenCalledWith(REFUSED.message));
    expect(screen.queryByText("May 9, 2020")).not.toBeInTheDocument();

    // A later render of the page doesn't toast the refusal again.
    rerender();
    expect(toastError).toHaveBeenCalledTimes(1);

    await user.click(dialog.getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(deleteAction).toHaveBeenCalledTimes(2));
    expect(posted(deleteAction, 1)).toEqual({ accountTermId: "10" });
  });

  // `result` is the delete's, or null to cancel without one. A refused dialog
  // is then cancelled; a successful one closes itself.
  it.each([
    { when: "a change is deleted", from: [newest, older], result: DELETED, to: [newest], focus: ADD },
    { when: "the only change is deleted", from: [older], result: DELETED, to: [], focus: ADD },
    {
      when: "a change is deleted and the dialog closes before its row goes",
      from: [newest, older],
      result: DELETED,
      to: [newest, older],
      focus: ADD,
    },
    { when: "a delete is cancelled", from: [newest, older], result: null, to: [], focus: DELETE_OLDER },
    {
      when: "a refused delete is closed with its row still there",
      from: [newest, older],
      result: REFUSED,
      to: [newest, older],
      focus: DELETE_OLDER,
    },
    {
      when: "a refused delete is closed with its row gone",
      from: [newest, older],
      result: REFUSED,
      to: [newest],
      focus: ADD,
    },
  ])("focuses $focus when $when", async ({ from, result, to, focus }) => {
    const user = userEvent.setup();
    renderPage({ terms: termsOf(...from) }, result ?? DELETED, { terms: termsOf(...to) });
    const dialog = await open(user);

    if (result) await user.click(dialog.getByRole("button", { name: "Delete" }));
    if (result === REFUSED) await waitFor(() => expect(toastError).toHaveBeenCalled());
    if (!result?.success) await user.click(dialog.getByRole("button", { name: "Cancel" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await waitFor(() => expect(button(focus)).toHaveFocus());
  });

  // As for Edit: Safari's mouse click, like fireEvent's, doesn't focus a button.
  it("focuses the Delete that opened the dialog, not the button focused before it", async () => {
    renderPage({ terms: termsOf(newest, older) });
    button(ADD).focus();
    fireEvent.click(button(DELETE_OLDER));
    const dialog = within(await screen.findByRole("dialog"));
    await userEvent.setup().click(dialog.getByRole("button", { name: "Cancel" }));

    await waitFor(() => expect(button(DELETE_OLDER)).toHaveFocus());
  });
});
