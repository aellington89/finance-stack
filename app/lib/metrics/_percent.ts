/**
 * Percent arithmetic, shared by the formulas in this folder and by whatever
 * else needs a plain share, such as the drilldown queries (Issue #143).
 *
 * These were defined three times, byte for byte: in assets-drilldown.ts,
 * liabilities-drilldown.ts, and inline inside getNetWorthDrivers. Pulling the
 * builders out into pure modules would have made it five, so they live here
 * instead. Like the rest of lib/metrics/, this module touches no database,
 * which is what lets the unit project import it.
 */

/** Rounds to two decimal places — the precision every percent column shows. */
export const round2 = (n: number): number => Math.round(n * 100) / 100;

/**
 * `num` as a percent of `den`, rounded to 2 dp. A zero denominator yields 0,
 * which is right for a share ("% of Total" when nothing moved) but wrong for a
 * rate of change — use `percentChange` for that.
 */
export const pct = (num: number, den: number): number =>
  den !== 0 ? round2((num / den) * 100) : 0;

/** As `pct`, but a zero denominator yields `null`: a rate with no base. */
export const pctOrNull = (num: number, den: number): number | null =>
  den !== 0 ? round2((num / den) * 100) : null;

/**
 * The change from `start` to `end` as a percent of the start's size, rounded to
 * 2 dp: the performance tables' `% Change` (Issue #712).
 *
 * Dividing by `|start|` gives the percent the sign of the change. Dividing by
 * the signed start made an overdrawn account's recovery (-$100 → +$50) read
 * -150% (Issue #143). From a start of zero, such as an account opened
 * mid-period, the change is undefined: `null`, which the UI shows as "—" rather
 * than a misleading 0.00%.
 */
export const percentChange = (start: number, end: number): number | null =>
  pctOrNull(end - start, Math.abs(start));
