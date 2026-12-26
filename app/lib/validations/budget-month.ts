import { formatMonthYear } from "@/lib/format/dates";

/**
 * The Budget tab's `month` search parameter (Issue #544): which month the
 * spending card shows. A URL is input, so it's checked here before it reaches
 * a query (docs/input-validation.md).
 */

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

export type BudgetMonthValidation =
  | { ok: true; month: string | null }
  | { ok: false; error: string };

/**
 * The months that can be shown: the current one, and the earliest with a
 * change to a budget or to the total.
 */
export interface BudgetMonthBounds {
  /** `YYYY-MM`, the month `getBudgetMonth()` read. */
  current: string;
  /** `YYYY-MM`, from `getEarliestBudgetMonths()`'s `any`; `null` with no budget or total history. */
  earliest: string | null;
}

/**
 * Validate a raw `month` at the page boundary. Returns the earlier month to
 * show, or `null` for the current month: no parameter, an empty one, or the
 * current month's own. An array takes its first value, as `validateDateRange()`
 * does.
 *
 * A month must be a real zero-padded `YYYY-MM` from `earliest` to `current`;
 * the strings compare in calendar order. Otherwise `error` is the sentence the
 * card shows, naming the months it can. With no budget or total history the
 * card isn't shown, so there's nowhere to show an error: any input is the
 * current month.
 */
export function parseBudgetMonth(
  raw: string | string[] | undefined,
  { current, earliest }: BudgetMonthBounds
): BudgetMonthValidation {
  const value = (Array.isArray(raw) ? raw[0] : raw) || undefined;
  if (earliest === null || value === undefined || value === current) {
    return { ok: true, month: null };
  }
  if (MONTH_RE.test(value) && value >= earliest && value < current) {
    return { ok: true, month: value };
  }
  return {
    ok: false,
    error:
      earliest >= current
        ? "There are no earlier months with a budget or total."
        : `Choose a month from ${formatMonthYear(`${earliest}-01`)} to ${formatMonthYear(`${current}-01`)}.`,
  };
}

/**
 * The `YYYY-MM` month `by` months from `month`, for the spending card's ‹ and ›
 * links (Issue #544) and the chart's default months (`budgetChartSpan()`, Issue
 * #560). Pure string arithmetic, with no clock or time zone.
 */
export function shiftMonth(month: string, by: number): string {
  const [year, m] = month.split("-").map(Number);
  const index = year * 12 + (m - 1) + by;
  const shiftedYear = Math.floor(index / 12);
  return `${shiftedYear}-${String(index - shiftedYear * 12 + 1).padStart(2, "0")}`;
}
