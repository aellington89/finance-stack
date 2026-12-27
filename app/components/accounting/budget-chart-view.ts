import { PERIOD_LABELS, budgetStatus, sortByUrgency } from "@/components/accounting/budget-view";
import { formatMonthName, formatMonthYear } from "@/lib/format/dates";
import { formatCurrency } from "@/lib/format/financial";
import type { BudgetMonthFigures } from "@/lib/queries/budgets";
import { BUDGET_PERIODS, type BudgetPeriod } from "@/lib/validations/budget";
import { budgetChartSpan } from "@/lib/validations/budget-chart";
import { shiftMonth } from "@/lib/validations/budget-month";
import { parseEntityId } from "@/lib/validations/id";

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

/** A month with no budget in force, in the tooltip and the table. */
export const NO_BUDGET = "No budget";

/** A month in the tooltip's words; `over` is `null` when it isn't over its cap. */
export function describeMonth(entry: BudgetChartMonth): { figures: string; over: string | null } {
  if (entry.period === null) return { figures: NO_BUDGET, over: null };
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

/** Whether a month is over its cap; a gap never is. */
export const isOver = (
  entry: BudgetChartMonth
): entry is Extract<BudgetChartMonth, { period: BudgetPeriod }> =>
  entry.period !== null && entry.overBy > 0;

/** "over its cap in 3 of 12 months with a monthly budget", from those months. */
function monthlySummary(monthly: readonly BudgetChartMonth[]): string {
  const over = monthly.filter(isOver).length;
  if (monthly.length === 1) {
    return `${over === 1 ? "" : "not "}over its cap in its one month with a monthly budget`;
  }
  return `over its cap in ${over} of ${monthly.length} months with a monthly budget`;
}

const LIST = new Intl.ListFormat("en-US");

/**
 * When a yearly budget passed its cap, from its months: the first one over in
 * each calendar year, and nothing of a year that stayed under. Its bars add up,
 * so a count of months would count one overrun again each month. Where the month
 * before has no yearly budget here, and it isn't January, the chart can't say
 * when it passed, so "already over" says only that it's over by then: the bar
 * counts the whole year's spending, months with no yearly budget included.
 */
function yearlySummary(yearly: readonly BudgetChartMonth[]): string {
  const years = new Set(yearly.map(({ month }) => month.slice(0, 4)));
  const passed = [...years].flatMap((year) => {
    const inYear = yearly.filter(({ month }) => month.startsWith(year));
    const first = inYear.find(isOver);
    if (first === undefined) return [];
    const before = shiftMonth(first.month, -1);
    const already =
      !first.month.endsWith("-01") && !inYear.some(({ month }) => month === before);
    return [{ verb: already ? "already over" : "passed", month: first.month }];
  });
  if (passed.length === 0) return "never over its yearly cap";
  return LIST.format(
    passed.map(({ verb, month }, i) => {
      const cap = i === 0 ? "its yearly cap" : "it";
      return `${verb} ${cap} in ${formatMonthYear(`${month}-01`)}`;
    })
  );
}

/**
 * The chart in one line, the monthly part first when the budget switched
 * period: "Dining, January–December 2026: over its cap in 3 of 12 months with a
 * monthly budget." It names the category and the span so its text changes
 * whenever they do, since a live region announces only a change. `months` is
 * the whole span and has at least one with a budget, as every chart does.
 */
export function chartSummary(category: string, months: readonly BudgetChartMonth[]): string {
  const monthly = months.filter(({ period }) => period === "month");
  const yearly = months.filter(({ period }) => period === "year");
  const parts: string[] = [];
  if (monthly.length > 0) parts.push(monthlySummary(monthly));
  if (yearly.length > 0) parts.push(yearlySummary(yearly));
  const span = spanLabel(months[0].month, months[months.length - 1].month);
  return `${category}, ${span}: ${parts.join("; ")}.`;
}

/** A category as the picker lists it. */
export interface BudgetChartOption {
  id: number;
  name: string;
}

/** What the **Month by month** card shows. `from` and `to` are the span's ends. */
export type BudgetChartState =
  /** No category budget was ever set, so there's no card. */
  | { kind: "hidden" }
  /** The date range can't be shown; `message` says why. */
  | { kind: "error"; message: string }
  /** No budget was in force in the span. */
  | { kind: "none"; from: string; to: string }
  /** The address names a category `options` doesn't; `name` is `null` when it isn't one at all. */
  | {
      kind: "unlisted";
      from: string;
      to: string;
      options: BudgetChartOption[];
      name: string | null;
    }
  | {
      kind: "figures";
      from: string;
      to: string;
      options: BudgetChartOption[];
      selected: number;
      months: BudgetChartMonth[];
    };

/**
 * What the card shows, from the tab's raw search parameters: `dateFrom` and
 * `dateTo` give the span (`budgetChartSpan()`), and `category` one of the
 * categories with a budget in it. With none chosen, or an empty one, it's the
 * most used budget in the span's latest month that has any. One that isn't
 * listed gets its own state, never another category's chart.
 *
 * `earliest` is `getEarliestBudgetMonths()`'s `categories`, and `categories` is
 * every category, to name one that isn't listed. `read` is `getBudgetMonths()`,
 * passed in so this is testable without a database, and isn't called when there
 * are no months to read. The options come from its rows, so the picker and the
 * chart can't disagree.
 */
export async function readBudgetChart(
  params: Record<string, string | string[] | undefined>,
  {
    current,
    earliest,
    categories,
  }: { current: string; earliest: string | null; categories: readonly BudgetChartOption[] },
  read: (from: string, to: string) => Promise<BudgetMonthFigures[]>
): Promise<BudgetChartState> {
  if (earliest === null) return { kind: "hidden" };
  const span = budgetChartSpan(params, { current, earliest });
  if (!span.ok) return { kind: "error", message: span.error };
  const { from, to } = span;

  const rows = await read(from, to);
  // The rows come by month, so the last one is in the latest month with a budget.
  const latest = rows.at(-1)?.month;
  if (latest === undefined) return { kind: "none", from, to };

  const names = new Map(rows.map((r) => [r.transactionCategoryId, r.category]));
  const options = [...names]
    .map(([id, name]) => ({ id, name }))
    .sort((a, b) => a.name.localeCompare(b.name));

  const { category } = params;
  const chosen = (Array.isArray(category) ? category[0] : category) || undefined;
  const selected =
    chosen === undefined
      ? sortByUrgency(rows.filter((r) => r.month === latest))[0].transactionCategoryId
      : parseEntityId(chosen);
  if (selected === null || !names.has(selected)) {
    const name = categories.find((c) => c.id === selected)?.name ?? null;
    return { kind: "unlisted", from, to, options, name };
  }
  const months = budgetChartMonths(rows, selected, from, to);
  return { kind: "figures", from, to, options, selected, months };
}
