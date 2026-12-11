import { DashboardPageHeader } from "@/components/dashboard/page-header";
import { DrilldownTabs } from "@/components/dashboard/drilldown-tabs";
import { BudgetsCard } from "@/components/accounting/budgets-card";
import { BudgetProgressCard } from "@/components/accounting/budget-progress-card";
import { BudgetTotalCard } from "@/components/accounting/budget-total-card";
import { readBudgetProgress } from "@/components/accounting/budget-view";
import {
  getBudgetMonth,
  getBudgetProgress,
  getBudgetProgressThrough,
  getBudgetTotal,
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
  // Until the total's gauge is on the card (Issue #555's second part), the
  // paging floor and Current budgets' history are both the category budgets'.
  const earliestRead = getEarliestBudgetMonths().then(({ categories }) => categories);
  // A URL is input: the month is validated before it reaches a query.
  const shownRead = Promise.all([searchParams, monthRead, earliestRead]).then(
    ([params, { month: current }, earliest]) =>
      parseBudgetMonth(params.month, { current, earliest })
  );
  const progressRead = Promise.all([shownRead, monthRead]).then(([shown, { month: current }]) =>
    readBudgetProgress(shown, current, {
      current: getBudgetProgress,
      through: getBudgetProgressThrough,
    })
  );
  // The list and the total read the same month, for the same reason (Issue #554).
  const budgetsRead = monthRead.then(({ month: current }) => getBudgets(current));
  const totalRead = monthRead.then(({ month: current }) => getBudgetTotal(current));
  const [budgets, total, { categories }, month, earliest, shown, progress] = await Promise.all([
    budgetsRead,
    totalRead,
    getTransactionFormOptions(),
    monthRead,
    earliestRead,
    shownRead,
    progressRead,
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
            ? { kind: "figures", rows: progress ?? [] }
            : { kind: "error", message: shown.error }
        }
        month={(shown.ok && shown.month) || month.month}
        current={month.month}
        earliest={earliest}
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
        hasHistory={earliest !== null}
        total={total}
        createAction={createBudget}
        updateAction={updateBudget}
        stopAction={stopBudget}
      />
    </div>
  );
}
