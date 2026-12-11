import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { BudgetsCard } from "@/components/accounting/budgets-card";
import type { Budget, BudgetMonth, BudgetTotal } from "@/lib/queries/budgets";
import type { ActionState } from "@/lib/actions/utils";

// Issue #542. All figures synthetic.

type Action = (prev: ActionState, formData: FormData) => Promise<ActionState>;

const ok = () => vi.fn<Action>(async () => ({ success: true, errors: {}, message: "" }));

const budget = (overrides: Partial<Budget> = {}): Budget => ({
  transactionCategoryId: 3,
  category: "Groceries",
  period: "month",
  amount: 600,
  monthlyShare: 600,
  since: "2026-11-01",
  ...overrides,
});

const categories = [
  { id: 3, name: "Groceries" },
  { id: 5, name: "Dining" },
];

// The month the page read, and the instant it ends; the tests run an hour
// before it unless they move the clock.
const MONTH: BudgetMonth = { month: "2026-12", label: "December 2026", endsAt: Date.UTC(2027, 0, 1) };

const NO_TOTAL: BudgetTotal = { total: null, allocated: 0, available: null, since: null };

const renderCard = (
  budgets: Budget[],
  actions: Partial<Record<"createAction" | "updateAction" | "stopAction", ReturnType<typeof ok>>> = {},
  options = categories,
  hasHistory = true,
  total = NO_TOTAL
) =>
  render(
    <BudgetsCard
      budgets={budgets}
      categories={options}
      month={MONTH}
      hasHistory={hasHistory}
      total={total}
      createAction={actions.createAction ?? ok()}
      updateAction={actions.updateAction ?? ok()}
      stopAction={actions.stopAction ?? ok()}
    />
  );

beforeEach(() => {
  const realNow = Date.now.bind(Date);
  const shift = realNow() - (MONTH.endsAt - 3_600_000);
  vi.spyOn(Date, "now").mockImplementation(() => realNow() - shift);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("BudgetsCard", () => {
  it("says there are no budgets and offers Add budget (AC10)", () => {
    renderCard([], {}, categories, false);
    expect(screen.getByText(/No budgets yet/)).toBeInTheDocument();
    expect(screen.queryByText(/No budgets are in force/)).not.toBeInTheDocument();
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Add budget" })).toBeEnabled();
  });

  it("says none is in force once every budget is stopped, pointing to Previous month and Add budget (#544 AC9)", () => {
    renderCard([]);
    expect(
      screen.getByText(
        "No budgets are in force. Earlier months keep the budgets they had: use Previous month (‹) on the spending card to look back, or Add budget to set a new one."
      )
    ).toBeInTheDocument();
    expect(screen.queryByText(/No budgets yet/)).not.toBeInTheDocument();
  });

  it("is titled Current budgets (#544 AC6)", () => {
    renderCard([budget()]);
    expect(screen.getByText("Current budgets")).toBeInTheDocument();
  });

  it("lists each budget with its period, cap and the month it started, in the order given", () => {
    renderCard([
      budget({ transactionCategoryId: 5, category: "Dining", period: "year", amount: 1200.5, monthlyShare: 100.05, since: "2026-12-01" }),
      budget(),
    ]);
    const rows = within(screen.getByRole("table", { name: "Budgets" })).getAllByRole("row").slice(1);
    expect(rows.map((r) => within(r).getAllByRole("cell")[0].textContent)).toEqual(["Dining", "Groceries"]);

    const groceries = screen.getByTestId("budget-3");
    expect(groceries).toHaveTextContent("Monthly");
    expect(groceries).toHaveTextContent("$600.00");
    expect(groceries).toHaveTextContent("November 2026");
    const dining = screen.getByTestId("budget-5");
    expect(dining).toHaveTextContent("Yearly");
    expect(dining).toHaveTextContent("$1,200.50");
    expect(dining).toHaveTextContent("December 2026");
  });

  it("shows a yearly budget's monthly share under its cap while a total is in force (#554 AC3)", () => {
    const yearly = budget({ transactionCategoryId: 5, category: "Dining", period: "year", amount: 1000, monthlyShare: 83.34 });
    renderCard([yearly, budget()], {}, categories, true, {
      total: 4000,
      allocated: 683.34,
      available: 3316.66,
      since: "2026-12-01",
    });
    expect(screen.getByTestId("budget-5")).toHaveTextContent("$1,000.00$83.34 a month");
    expect(screen.getByTestId("budget-3")).not.toHaveTextContent("a month");
  });

  it("shows no monthly share with no total in force (#554 AC3)", () => {
    renderCard([budget({ period: "year", amount: 1000, monthlyShare: 83.34 })]);
    expect(screen.getByTestId("budget-3")).not.toHaveTextContent("a month");
  });

  it("disables Add budget once every category has one, and says why, keeping it in the Tab order", async () => {
    const user = userEvent.setup();
    renderCard([budget(), budget({ transactionCategoryId: 5, category: "Dining" })]);
    const add = screen.getByRole("button", { name: "Add budget" });
    expect(add).toHaveAttribute("aria-disabled", "true");
    expect(add).toHaveAccessibleDescription("Every category has a budget.");
    expect(screen.getByText("Every category has a budget.")).toBeVisible();

    // Reachable by Tab, so its reason is read, but it opens nothing.
    await user.tab();
    expect(add).toHaveFocus();
    await user.click(add);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("returns focus to the row's Edit button when its dialog is cancelled", async () => {
    const user = userEvent.setup();
    renderCard([budget()]);
    const edit = screen.getByRole("button", { name: "Edit budget Groceries" });
    await user.click(edit);
    const dialog = await screen.findByRole("dialog", { name: "Edit budget" });
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await waitFor(() => expect(edit).toHaveFocus());
  });

  it("asks before stopping, for that row's category (AC4)", async () => {
    const user = userEvent.setup();
    const stopAction = ok();
    renderCard([budget(), budget({ transactionCategoryId: 5, category: "Dining" })], { stopAction });
    await user.click(screen.getByRole("button", { name: "Stop budget Dining" }));

    const dialog = await screen.findByRole("dialog", { name: "Stop this budget?" });
    expect(dialog).toHaveTextContent("Dining has no budget from December 2026 on.");
    expect(stopAction).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole("button", { name: "Stop budget" }));
    await waitFor(() => expect(stopAction).toHaveBeenCalledTimes(1));
    expect(stopAction.mock.calls[0][1].get("transactionCategoryId")).toBe("5");
  });

  it("focuses Add budget after a stop, since the row and its Stop button go", async () => {
    const user = userEvent.setup();
    // The dialog closes on a success that has a message, as the action's has.
    const stopAction = vi.fn<Action>(async () => ({ success: true, errors: {}, message: "Budget stopped." }));
    renderCard([budget()], { stopAction });
    await user.click(screen.getByRole("button", { name: "Stop budget Groceries" }));
    const dialog = await screen.findByRole("dialog", { name: "Stop this budget?" });
    await user.click(within(dialog).getByRole("button", { name: "Stop budget" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await waitFor(() => expect(screen.getByRole("button", { name: "Add budget" })).toHaveFocus());
  });

  it("returns focus to the row's Stop button when a stop is cancelled", async () => {
    const user = userEvent.setup();
    renderCard([budget()]);
    const stop = screen.getByRole("button", { name: "Stop budget Groceries" });
    await user.click(stop);
    const dialog = await screen.findByRole("dialog", { name: "Stop this budget?" });
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await waitFor(() => expect(stop).toHaveFocus());
  });
});
