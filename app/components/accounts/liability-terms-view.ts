import type { LiabilityTermsChange } from "@/lib/queries/liability-terms";
import { isValidIsoDate } from "@/lib/validations/date-range";

/**
 * The Rates and limits dialog's view helpers (Issue #608), client-safe and
 * unit-tested. Every figure shown as in force reads termsInForceOn() in
 * lib/queries/liability-terms.ts, never changeInForceOn() here.
 */

/**
 * The last date a change may take: the account's closed date when that's
 * before `today`, else `today`, as the save's own check bounds it. A new
 * change starts on it, and it's the date picker's `max`. Both are
 * `YYYY-MM-DD`, which compare as dates.
 */
export function lastChangeDate(today: string, closedDate: string | null): string {
  return closedDate !== null && closedDate < today ? closedDate : today;
}

/**
 * The change in force on `date`: the latest one on or before it, or `null`.
 * `history` is newest first, as `getLiabilityTerms()` gives it. This is the
 * form's copy of termsInForceOn(), only for prefilling a new change.
 */
export function changeInForceOn(history: LiabilityTermsChange[], date: string): LiabilityTermsChange | null {
  return history.find((change) => change.effectiveOn <= date) ?? null;
}

/**
 * Whether a date input holds a whole date. A year typed digit by digit passes
 * through real dates such as 0202-05-09, so one before 1900 doesn't count.
 */
export function isCompleteDate(date: string): boolean {
  return isValidIsoDate(date) && date >= "1900-01-01";
}
