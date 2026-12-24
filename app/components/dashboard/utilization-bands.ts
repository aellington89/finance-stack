/** Where a credit gauge's arc ends: at the limit. The pointer stays there past it. */
export const UTILIZATION_GAUGE_MAX = 100;

/**
 * The credit utilization bands (Issue #657), in percent of the limit: none,
 * low, moderate, elevated, and high. A band ends just under its `max`, where
 * the next begins, so its color follows the whole percent `budgetStatus()`
 * shows: 9.5% reads "9%" and is low, and 10% is moderate. The colors are in
 * globals.css, for each theme.
 */
export const UTILIZATION_BANDS = [
  { max: 1, color: "var(--utilization-none)" },
  { max: 10, color: "var(--utilization-low)" },
  { max: 30, color: "var(--utilization-moderate)" },
  { max: 50, color: "var(--utilization-elevated)" },
  { max: UTILIZATION_GAUGE_MAX, color: "var(--utilization-high)" },
];

/** The color for a percent of the limit, unrounded; the last band's from its end up. */
export function utilizationColor(percent: number): string {
  const band = UTILIZATION_BANDS.find(({ max }) => percent < max) ?? UTILIZATION_BANDS.at(-1)!;
  return band.color;
}
