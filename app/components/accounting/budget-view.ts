import { RANGE_COLORS } from "@/components/charts/range-colors";
import type { BudgetPeriod } from "@/lib/validations/budget";
import type { BudgetMonthValidation } from "@/lib/validations/budget-month";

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
 * The `YYYY-MM` month `by` months from `month` (Issue #544), for the spending
 * card's ‹ and › links. Pure string arithmetic, with no clock or time zone.
 */
export function shiftMonth(month: string, by: number): string {
  const [year, m] = month.split("-").map(Number);
  const index = year * 12 + (m - 1) + by;
  const shiftedYear = Math.floor(index / 12);
  return `${shiftedYear}-${String(index - shiftedYear * 12 + 1).padStart(2, "0")}`;
}

/**
 * The spending read for the month the Budget tab shows (Issue #544), from
 * `parseBudgetMonth()`'s verdict: the current month's as #543 reads it, an
 * earlier month's as it stood at its end, or none for a month that can't be
 * shown. The reads are passed in so the choice is testable without a database.
 */
export function readBudgetProgress<T>(
  shown: BudgetMonthValidation,
  current: string,
  reads: { current: (month: string) => T; through: (month: string) => T }
): T | null {
  if (!shown.ok) return null;
  return shown.month === null ? reads.current(current) : reads.through(shown.month);
}
