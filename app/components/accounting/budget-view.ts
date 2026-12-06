import type { BudgetPeriod } from "@/lib/validations/budget";

/** How the Budget tab names each period (Issue #542). */
export const PERIOD_LABELS: Record<BudgetPeriod, string> = {
  month: "Monthly",
  year: "Yearly",
};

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
