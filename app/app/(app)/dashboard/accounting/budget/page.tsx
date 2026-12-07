import { DashboardPageHeader } from "@/components/dashboard/page-header";
import { DrilldownTabs } from "@/components/dashboard/drilldown-tabs";
import { BudgetsCard } from "@/components/accounting/budgets-card";
import { BudgetProgressCard } from "@/components/accounting/budget-progress-card";
import { getBudgetMonth, getBudgetProgress, getBudgets } from "@/lib/queries/budgets";
import { getTransactionFormOptions } from "@/lib/queries/transactions";
import { createBudget, stopBudget, updateBudget } from "@/lib/actions/budget";

// Explicit, though the dashboard layout already forces it: the budgets in
// force depend on Postgres's CURRENT_DATE, so nothing of this page may ever be
// cached (Issue #542).
export const dynamic = "force-dynamic";

export default async function AccountingBudgetPage() {
  // Postgres's month, the one every change applies from, and the instant it
  // ends, so a dialog opened after that says so rather than saving. The
  // spending figures are read for that same month, so the card's description
  // can't name one month above the next one's figures (Issue #543).
  const monthRead = getBudgetMonth();
  const [budgets, { categories }, month, progress] = await Promise.all([
    getBudgets(),
    getTransactionFormOptions(),
    monthRead,
    monthRead.then((m) => getBudgetProgress(m.month)),
  ]);

  return (
    <div className="space-y-6">
      <DashboardPageHeader
        title="Budget"
        subnav={<DrilldownTabs section="accounting" />}
      />
      <BudgetProgressCard
        rows={progress}
        monthLabel={month.label}
        year={month.month.slice(0, 4)}
      />
      <BudgetsCard
        budgets={budgets}
        categories={categories}
        month={month}
        createAction={createBudget}
        updateAction={updateBudget}
        stopAction={stopBudget}
      />
    </div>
  );
}
