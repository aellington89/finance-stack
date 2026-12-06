import { DashboardPageHeader } from "@/components/dashboard/page-header";
import { DrilldownTabs } from "@/components/dashboard/drilldown-tabs";
import { BudgetsCard } from "@/components/accounting/budgets-card";
import { getBudgetMonth, getBudgets } from "@/lib/queries/budgets";
import { getTransactionFormOptions } from "@/lib/queries/transactions";
import { createBudget, stopBudget, updateBudget } from "@/lib/actions/budget";

// Explicit, though the dashboard layout already forces it: the budgets in
// force depend on Postgres's CURRENT_DATE, so nothing of this page may ever be
// cached (Issue #542).
export const dynamic = "force-dynamic";

export default async function AccountingBudgetPage() {
  // Postgres's month, the one every change applies from, and the instant it
  // ends, so a dialog opened after that says so rather than saving.
  const [budgets, { categories }, month] = await Promise.all([
    getBudgets(),
    getTransactionFormOptions(),
    getBudgetMonth(),
  ]);

  return (
    <div className="space-y-6">
      <DashboardPageHeader
        title="Budget"
        subnav={<DrilldownTabs section="accounting" />}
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
