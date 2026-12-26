import { formatMonthYear } from "@/lib/format/dates";
import { shiftMonth } from "@/lib/validations/budget-month";
import { validateDateRange } from "@/lib/validations/date-range";

/**
 * The Budget tab's `dateFrom` and `dateTo` search parameters (Issue #560):
 * which months the month-by-month chart covers. A URL is input, so it's checked
 * here before it reaches a query (docs/input-validation.md).
 */

/** How many months the chart covers with no date range, the current one included. */
const DEFAULT_MONTHS = 12;

export type BudgetChartSpan =
  | { ok: true; from: string; to: string }
  | { ok: false; error: string };

/** The months the chart can cover. With no category budget ever set, it isn't shown. */
export interface BudgetChartBounds {
  /** `YYYY-MM`, the month `getBudgetMonth()` read. */
  current: string;
  /** `YYYY-MM`, from `getEarliestBudgetMonths()`'s `categories`, not `any`, which counts the total. */
  earliest: string;
}

/** "November 2026" for `2026-11`. */
const monthLabel = (month: string) => formatMonthYear(`${month}-01`);

/**
 * The chart's first and last months, `YYYY-MM` and inclusive, from the raw
 * search parameters.
 *
 * A range snaps to the whole months that hold its days, and is cut to the
 * months from `earliest` to `current`: months before a budget existed aren't
 * judged (ADR 0008). One with a single end is open at the other. With neither,
 * it's the last 12 months, cut the same way.
 *
 * Otherwise `error` is the sentence the card shows: `validateDateRange()`'s for
 * a bad date or a start after its end, or the months it can show when the range
 * holds none of them.
 */
export function budgetChartSpan(
  params: Record<string, string | string[] | undefined>,
  { current, earliest }: BudgetChartBounds
): BudgetChartSpan {
  const range = validateDateRange(params);
  if (!range.ok) return range;
  const { dateFrom, dateTo } = range;

  // The app never writes a change to a later month, but a hand-inserted one
  // could be the earliest. The current month can still be shown.
  const first = earliest < current ? earliest : current;

  // Zero-padded, so these strings compare in calendar order.
  const start =
    dateFrom?.slice(0, 7) ?? (dateTo ? first : shiftMonth(current, 1 - DEFAULT_MONTHS));
  const end = dateTo?.slice(0, 7) ?? current;
  const from = start > first ? start : first;
  const to = end < current ? end : current;
  if (from <= to) return { ok: true, from, to };

  return {
    ok: false,
    error:
      first === current
        ? `Choose dates in ${monthLabel(current)}.`
        : `Choose dates from ${monthLabel(first)} to ${monthLabel(current)}.`,
  };
}
