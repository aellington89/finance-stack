import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { BudgetCategoryPicker } from "@/components/accounting/budget-category-picker";
import { BudgetChartTable } from "@/components/accounting/budget-chart-table";
import {
  chartSummary,
  describeBars,
  spanLabel,
  spanPhrase,
  type BudgetChartState,
} from "@/components/accounting/budget-chart-view";
import { BUDGET_PATH } from "@/components/accounting/budget-view";
import { BudgetHistoryChart } from "@/components/charts/budget-history-chart";
import { DateRangeError } from "@/components/dashboard/date-range-error";
import { DashboardDateRangeFilter } from "@/components/dashboard/date-range-filter";

interface BudgetChartCardProps {
  /** What `readBudgetChart()` made of the address. */
  state: BudgetChartState;
}

/**
 * The Budget tab's spending against one budget's cap, month by month (Issue
 * #560): the category and the date range, a line that sums the chart up, the
 * chart, and its table for screen readers. With no category budget ever set it
 * renders nothing.
 *
 * The controls, and the line under them, are in the same place in every state
 * that has them. React then keeps each one's element, so a control keeps focus
 * when what it chose arrives, and the line, a live region, is announced: one
 * that mounts with its text isn't.
 */
export function BudgetChartCard({ state }: BudgetChartCardProps) {
  if (state.kind === "hidden") return null;

  const shown = state.kind === "figures" ? state : null;

  return (
    <Card>
      <CardHeader>
        <CardTitle>Month by month</CardTitle>
        {/* The date range has a fixed width, wider than the card on a 320 px screen, and
            would widen the header's grid too without min-w-0. */}
        <div
          role="group"
          aria-label="Month by month"
          className="flex min-w-0 flex-wrap items-center gap-2 *:max-w-full"
        >
          {"options" in state && (
            <BudgetCategoryPicker options={state.options} selected={shown?.selected ?? null} />
          )}
          {/* A new range keeps the category on screen, even one that wasn't chosen, unless
              another one is still loading (alsoSet in date-range-filter.tsx). */}
          <DashboardDateRangeFilter
            basePath={BUDGET_PATH}
            placeholder="Last 12 months (default)"
            scroll={false}
            alsoSet={shown ? { category: String(shown.selected) } : undefined}
          />
        </div>
        {shown && (
          <CardDescription>
            {`${spanLabel(shown.from, shown.to)}. ${describeBars(shown.months)}`}
          </CardDescription>
        )}
      </CardHeader>
      <CardContent className="space-y-4">
        {/* Not hidden when it's empty, which would take the live region away. */}
        <p aria-live="polite" className="empty:mb-0">
          {messageFor(state)}
        </p>
        {state.kind === "error" && <DateRangeError message={state.message} />}
        {shown && (
          <div>
            <BudgetHistoryChart category={nameOf(shown)} months={shown.months} />
            <BudgetChartTable category={nameOf(shown)} months={shown.months} />
          </div>
        )}
      </CardContent>
    </Card>
  );
}

type Shown = Exclude<BudgetChartState, { kind: "hidden" }>;
type Figures = Extract<BudgetChartState, { kind: "figures" }>;

/** The category shown; `readBudgetChart()` selects only one that it lists. */
const nameOf = ({ options, selected }: Figures) =>
  options.find(({ id }) => id === selected)?.name ?? "";

/** The live line: the chart in words, or why there isn't one. An error's alert speaks for itself. */
function messageFor(state: Shown): string {
  switch (state.kind) {
    case "error":
      return "";
    case "none":
      return `No budgets were in force ${spanPhrase(state.from, state.to)}.`;
    case "unlisted": {
      const category = state.name ?? "That category";
      return `${category} had no budget ${spanPhrase(state.from, state.to)}. Choose another category.`;
    }
    case "figures":
      return chartSummary(nameOf(state), state.months);
  }
}
