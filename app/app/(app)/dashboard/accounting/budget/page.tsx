import { DashboardPageHeader } from "@/components/dashboard/page-header";
import { DrilldownTabs } from "@/components/dashboard/drilldown-tabs";
import { BudgetsCard } from "@/components/accounting/budgets-card";
import { BudgetProgressCard } from "@/components/accounting/budget-progress-card";
import { BudgetTotalCard } from "@/components/accounting/budget-total-card";
import { budgetHistoryBounds, readBudgetFigures } from "@/components/accounting/budget-view";
import {
  getBudgetMonth,
  getBudgetProgress,
  getBudgetProgressThrough,
  getBudgetTotal,
  getBudgetTotalProgress,
  getBudgets,
  getEarliestBudgetMonths,
} from "@/lib/queries/budgets";
import { getTransactionFormOptions } from "@/lib/queries/transactions";
import {
  createBudget,
  createBudgetTotal,
  stopBudget,
  stopBudgetTotal,
  updateBudget,
  updateBudgetTotal,
} from "@/lib/actions/budget";
import { parseBudgetMonth } from "@/lib/validations/budget-month";

// Explicit, though the dashboard layout already forces it: the budgets in
// force depend on Postgres's CURRENT_DATE, so nothing of this page may ever be
// cached (Issue #542).
export const dynamic = "force-dynamic";

export default async function AccountingBudgetPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  // Postgres's month, the one every change applies from, and the instant it
  // ends, so a dialog opened after that says so rather than saving. It's read
  // once: the `month` parameter is checked against it, and the current
  // month's figures are read for it, so the card can't name one month above
  // the next one's figures (Issues #543, #544).
  const monthRead = getBudgetMonth();
  // The card pages back to the earliest change to a budget or to the total;
  // Current budgets' empty state reads the category budgets' history alone
  // (Issue #555).
  const historyRead = getEarliestBudgetMonths().then(budgetHistoryBounds);
  // A URL is input: the month is validated before it reaches a query.
  const shownRead = Promise.all([searchParams, monthRead, historyRead]).then(
    ([params, { month: current }, { earliest }]) =>
      parseBudgetMonth(params.month, { current, earliest })
  );
  // The budgets and the total read the same month (Issue #555).
  const figuresRead = Promise.all([shownRead, monthRead]).then(([shown, { month: current }]) =>
    readBudgetFigures(shown, current, {
      current: getBudgetProgress,
      through: getBudgetProgressThrough,
      total: getBudgetTotalProgress,
    })
  );
  // The list and the total read the same month, for the same reason (Issue #554).
  const budgetsRead = monthRead.then(({ month: current }) => getBudgets(current));
  const totalRead = monthRead.then(({ month: current }) => getBudgetTotal(current));
  const [budgets, total, { categories }, month, history, shown, figures] = await Promise.all([
    budgetsRead,
    totalRead,
    getTransactionFormOptions(),
    monthRead,
    historyRead,
    shownRead,
    figuresRead,
  ]);

  return (
    <div className="space-y-6">
      <DashboardPageHeader
        title="Budget"
        subnav={<DrilldownTabs section="accounting" />}
      />
      <BudgetProgressCard
        state={
          shown.ok
            ? { kind: "figures", rows: figures?.rows ?? [], total: figures?.total ?? null }
            : { kind: "error", message: shown.error }
        }
        month={(shown.ok && shown.month) || month.month}
        current={month.month}
        earliest={history.earliest}
      />
      <BudgetTotalCard
        total={total}
        month={month}
        createAction={createBudgetTotal}
        updateAction={updateBudgetTotal}
        stopAction={stopBudgetTotal}
      />
      <BudgetsCard
        budgets={budgets}
        categories={categories}
        month={month}
        hasHistory={history.hasHistory}
        total={total}
        createAction={createBudget}
        updateAction={updateBudget}
        stopAction={stopBudget}
      />
    </div>
  );
}
