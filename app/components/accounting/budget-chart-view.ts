import { PERIOD_LABELS, budgetStatus } from "@/components/accounting/budget-view";
import { formatMonthName, formatMonthYear } from "@/lib/format/dates";
import { formatCurrency } from "@/lib/format/financial";
import type { BudgetMonthFigures } from "@/lib/queries/budgets";
import { BUDGET_PERIODS, type BudgetPeriod } from "@/lib/validations/budget";
import { shiftMonth } from "@/lib/validations/budget-month";

/**
 * The logic behind the Budget tab's month-by-month chart (Issue #560), with no
 * React, so it's tested without drawing one. Months are `YYYY-MM`.
 */

/**
 * One month of a budget: its figures, or a gap when no budget was in force.
 * `period` tells the two apart.
 */
export type BudgetChartMonth =
  | {
      month: string;
      period: BudgetPeriod;
      /** The month's spending, or a yearly budget's year to date through it. */
      spent: number;
      cap: number;
      /** How far over the cap; 0 at or under it. */
      overBy: number;
    }
  | { month: string; period: null; spent: null; cap: null; overBy: null };

/**
 * A category's months from `from` to `to`, both included, from
 * `getBudgetMonths()`'s rows for every category. It has no row for a month with
 * no budget in force, so that month is a gap here. "Over" is the gauges' rule
 * (`budgetStatus()`).
 */
export function budgetChartMonths(
  rows: readonly BudgetMonthFigures[],
  categoryId: number,
  from: string,
  to: string
): BudgetChartMonth[] {
  const byMonth = new Map(
    rows.filter((r) => r.transactionCategoryId === categoryId).map((r) => [r.month, r])
  );
  const months: BudgetChartMonth[] = [];
  for (let month = from; month <= to; month = shiftMonth(month, 1)) {
    const row = byMonth.get(month);
    months.push(
      row === undefined
        ? { month, period: null, spent: null, cap: null, overBy: null }
        : {
            month,
            period: row.period,
            spent: row.actual,
            cap: row.cap,
            overBy: budgetStatus(row.actual, row.cap).overBy,
          }
    );
  }
  return months;
}

/**
 * The months where the budget turned from monthly to yearly or back, each with
 * its new period. A month is compared with the last one that had a budget, so a
 * gap doesn't hide a switch, and the first budget isn't one.
 */
export function periodSwitches(
  months: readonly BudgetChartMonth[]
): { month: string; period: BudgetPeriod }[] {
  const switches: { month: string; period: BudgetPeriod }[] = [];
  let last: BudgetPeriod | null = null;
  for (const { month, period } of months) {
    if (period === null) continue;
    if (last !== null && period !== last) switches.push({ month, period });
    last = period;
  }
  return switches;
}

/** A month in the tooltip's words; `over` is `null` when it isn't over its cap. */
export function describeMonth(entry: BudgetChartMonth): { figures: string; over: string | null } {
  if (entry.period === null) return { figures: "No budget", over: null };
  return {
    figures: `${formatCurrency(entry.spent)} of ${formatCurrency(entry.cap)}`,
    over: entry.overBy > 0 ? `Over by ${formatCurrency(entry.overBy)}` : null,
  };
}

const BAR_MEANS: Record<BudgetPeriod, string> = {
  month: "the month's spending",
  year: "the year's spending through that month",
};

/**
 * What a bar means, for the periods in the chart only, monthly first. Empty
 * when every month is a gap.
 */
export function describeBars(months: readonly BudgetChartMonth[]): string {
  return BUDGET_PERIODS.filter((period) => months.some((m) => m.period === period))
    .map((period) => `${PERIOD_LABELS[period]} budget: each bar is ${BAR_MEANS[period]}.`)
    .join(" ");
}

/** A span's two ends in words; the first names its year only when they differ. */
function spanEnds(from: string, to: string): [string, string] {
  const sameYear = from.slice(0, 4) === to.slice(0, 4);
  const start = sameYear ? formatMonthName(`${from}-01`) : formatMonthYear(`${from}-01`);
  return [start, formatMonthYear(`${to}-01`)];
}

/** "December 2026", "January–December 2026", or "November 2025–October 2026". */
export function spanLabel(from: string, to: string): string {
  const [start, end] = spanEnds(from, to);
  return from === to ? end : `${start}–${end}`;
}

/**
 * The same span inside a sentence: "in December 2026", "from January to March
 * 2026", or "from November 2025 to October 2026".
 */
export function spanPhrase(from: string, to: string): string {
  const [start, end] = spanEnds(from, to);
  return from === to ? `in ${end}` : `from ${start} to ${end}`;
}
