import { formatCurrency } from "@/lib/format/financial";
import { percentChange } from "@/lib/metrics/_percent";

/** What a "to Date" card says about the change from the previous period. */
export interface ChangeInfo {
  /** `null` when there's nothing to compare with: a previous amount of zero. */
  percent: number | null;
  direction: "up" | "down" | "none";
  label: string; // e.g. "vs. Feb: $24,368.99"
}

/**
 * The change from the previous period's amount to the current one. The
 * direction compares the amounts, so a change too small to show as a percent
 * still has an arrow.
 */
export function accountingChange(
  current: number,
  previous: number,
  prevLabel: string
): ChangeInfo {
  // Not left to percentChange(): from zero to zero it gives null, "unknown",
  // where nothing has changed.
  if (current === previous) {
    return { percent: 0, direction: "none", label: `vs. ${prevLabel}` };
  }
  return {
    percent: percentChange(previous, current),
    direction: current > previous ? "up" : "down",
    label: `vs. ${prevLabel}: ${formatCurrency(previous)}`,
  };
}
