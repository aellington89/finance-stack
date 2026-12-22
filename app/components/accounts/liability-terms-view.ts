/**
 * The Rates and limits dialog's view helpers (Issue #608), client-safe and
 * unit-tested. Every figure the card shows reads termsInForceOn() instead
 * (ADR 0011).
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
