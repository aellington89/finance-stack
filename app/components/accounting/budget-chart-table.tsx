import {
  NO_BUDGET,
  isOver,
  spanLabel,
  type BudgetChartMonth,
} from "@/components/accounting/budget-chart-view";
import { PERIOD_LABELS } from "@/components/accounting/budget-view";
import { formatMonthYear } from "@/lib/format/dates";
import { formatCurrency } from "@/lib/format/financial";

interface BudgetChartTableProps {
  /** The category's name. */
  category: string;
  /** The chart's months, gaps included (`budgetChartMonths()`); at least one. */
  months: BudgetChartMonth[];
}

/**
 * The month-by-month chart's figures as a table for screen readers (Issue #560).
 * The relative wrapper keeps the hidden one from widening the page. Not
 * `ui/table.tsx`, whose scrolling box could be a Tab stop with nothing to see.
 */
export function BudgetChartTable({ category, months }: BudgetChartTableProps) {
  const span = spanLabel(months[0].month, months[months.length - 1].month);
  return (
    <div className="relative">
      <div className="sr-only">
        <table>
          <caption>{`${category} by month, ${span}`}</caption>
          <thead>
            <tr>
              <th scope="col">Month</th>
              <th scope="col">Budget</th>
              <th scope="col">Spent</th>
              <th scope="col">Cap</th>
              <th scope="col">Over by</th>
            </tr>
          </thead>
          <tbody>
            {months.map((entry) => (
              <tr key={entry.month}>
                <th scope="row">{formatMonthYear(`${entry.month}-01`)}</th>
                <td>{entry.period === null ? NO_BUDGET : PERIOD_LABELS[entry.period]}</td>
                <td>{entry.period !== null && formatCurrency(entry.spent)}</td>
                <td>{entry.period !== null && formatCurrency(entry.cap)}</td>
                <td>{entry.period !== null && isOver(entry) && formatCurrency(entry.overBy)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
