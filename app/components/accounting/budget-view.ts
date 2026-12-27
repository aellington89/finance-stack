import { RANGE_COLORS } from "@/components/charts/range-colors";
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

/** How a budget stands against its cap (Issue #543). */
export interface BudgetStatus {
  /** Percent of the cap used, unrounded and floored at 0: the gauge's value. */
  percent: number;
  /** The whole percent, rounded toward the cap: "100%" only exactly at it. */
  percentLabel: string;
  /** What's left under the cap; 0 once over it. */
  remaining: number;
  /** How far over the cap; 0 at or under it. */
  overBy: number;
  /** `near` above 80 % and up to the cap, `over` strictly past it. */
  state: "under" | "near" | "over";
}

/**
 * A budget's figures from its period's spending and its cap. Everything is
 * worked in whole cents, multiplied before dividing, so $29.00 of $100.00 is
 * exactly 29 and $472.10 of $600.00 leaves exactly $127.90.
 *
 * The label rounds down at or under the cap and up over it, so it never reads
 * "100%" beside "Over by $0.50". The state's bounds match GaugeBadge's
 * inclusive segment bounds, so a budget at exactly 80 % is green in both.
 */
export function budgetStatus(actual: number, cap: number): BudgetStatus {
  const actualCents = Math.round(actual * 100);
  const capCents = Math.round(cap * 100);
  const percent = (Math.max(0, actualCents) * 100) / capCents;
  const rounded = percent <= 100 ? Math.floor(percent) : Math.ceil(percent);
  return {
    percent,
    percentLabel: `${rounded}%`,
    remaining: Math.max(0, capCents - actualCents) / 100,
    overBy: Math.max(0, actualCents - capCents) / 100,
    state: percent > 100 ? "over" : percent > 80 ? "near" : "under",
  };
}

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
