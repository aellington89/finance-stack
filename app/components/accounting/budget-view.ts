import { RANGE_COLORS } from "@/components/charts/range-colors";
import { budgetStatus } from "@/lib/metrics/budget-status";
import type { BudgetPeriod } from "@/lib/validations/budget";
import type { BudgetMonthValidation } from "@/lib/validations/budget-month";

/** The Budget tab; with no `month`, it shows the current month. */
export const BUDGET_PATH = "/dashboard/accounting/budget";

/** How the Budget tab names each period (Issue #542). */
export const PERIOD_LABELS: Record<BudgetPeriod, string> = {
  month: "Monthly",
  year: "Yearly",
};

/** The budget gauge's scale: percent of the cap, pinned at its end past 150 %. */
export const BUDGET_GAUGE_MAX = 150;

/**
 * Green to 80 %, yellow above it to the cap, red past the cap. GaugeBadge's
 * bounds are inclusive, so these agree with `budgetStatus()`'s states.
 */
export const BUDGET_GAUGE_SEGMENTS = [
  { max: 80, color: RANGE_COLORS.green },
  { max: 100, color: RANGE_COLORS.yellow },
  { max: BUDGET_GAUGE_MAX, color: RANGE_COLORS.red },
];

/**
 * Budgets by percent of their cap used, highest first, so every one over its
 * cap comes first; ties by category name. Returns a new array.
 */
export function sortByUrgency<T extends { category: string; actual: number; cap: number }>(
  rows: readonly T[],
): T[] {
  return rows
    .map((row) => ({ row, percent: budgetStatus(row.actual, row.cap).percent }))
    .sort((a, b) => b.percent - a.percent || a.row.category.localeCompare(b.row.category))
    .map(({ row }) => row);
}

/**
 * Whether the month the page read has ended at `now`, from the instant it ends
 * in the database's time zone (`getBudgetMonth()`). Once it has, a save would
 * be refused, so a dialog opened then says so instead of offering one. Call it
 * from an event handler, since `now` defaults to the clock (as `todayAsOf()`
 * in recurring-schedule-view.ts is).
 */
export function monthHasTurned(endsAt: number, now: number = Date.now()): boolean {
  return now >= endsAt;
}

/**
 * The Budget tab's address with `changes` made to its current parameters
 * (Issue #560): a string sets one, `null` removes it, and the rest are kept, so
 * one card's control keeps what another's set. `params` isn't changed, since
 * `useSearchParams()` gives a read-only one. A control passes
 * `useLatestAddress()`'s `latest`, which has a change that's still loading too.
 */
export function budgetHref(
  params: URLSearchParams,
  changes: Record<string, string | null>
): string {
  const next = new URLSearchParams(params.toString());
  for (const [name, value] of Object.entries(changes)) {
    if (value === null) next.delete(name);
    else next.set(name, value);
  }
  const qs = next.toString();
  return qs ? `${BUDGET_PATH}?${qs}` : BUDGET_PATH;
}

/**
 * The figures for the month the Budget tab shows (Issues #544, #555), from
 * `parseBudgetMonth()`'s verdict: the budgets' spending (the current month's as
 * #543 reads it, an earlier month's as it stood at its end) and the monthly
 * total's spending for that same month; nothing for a month that can't be
 * shown. The reads are passed in so the choice is testable without a database.
 */
export async function readBudgetFigures<R, T>(
  shown: BudgetMonthValidation,
  current: string,
  reads: {
    current: (month: string) => Promise<R>;
    through: (month: string) => Promise<R>;
    total: (month: string) => Promise<T>;
  }
): Promise<{ rows: R; total: T } | null> {
  if (!shown.ok) return null;
  const [rows, total] = await Promise.all([
    shown.month === null ? reads.current(current) : reads.through(shown.month),
    reads.total(shown.month ?? current),
  ]);
  return { rows, total };
}

/**
 * What the Budget tab reads from its history (Issues #555, #560), from
 * `getEarliestBudgetMonths()`: the spending card pages back to the earliest
 * change to a budget or to the total (`earliest`), while the month-by-month
 * chart starts no earlier than the first category budget (`earliestCap`), and
 * Current budgets' empty state says earlier months kept their budgets only when
 * there ever was one (`hasHistory`).
 */
export function budgetHistoryBounds({
  any,
  categories,
}: {
  any: string | null;
  categories: string | null;
}): { earliest: string | null; earliestCap: string | null; hasHistory: boolean } {
  return { earliest: any, earliestCap: categories, hasHistory: categories !== null };
}
