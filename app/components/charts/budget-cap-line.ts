import type { ScaleFunction } from "recharts";
import type { BudgetChartMonth } from "@/components/accounting/budget-chart-view";
import { RANGE_COLORS } from "@/components/charts/range-colors";

/**
 * What the Budget tab's month-by-month chart draws over its bars (Issue #560),
 * worked out here so it's tested without drawing one.
 */

/**
 * The cap line is drawn twice, `capOutline` under `cap`: alone, it's under 3:1
 * on a bar over its cap.
 */
export const BUDGET_CHART_COLORS = {
  spent: RANGE_COLORS.blue,
  over: "var(--destructive)",
  cap: "var(--foreground)",
  capOutline: "var(--card)",
  switchLine: "var(--muted-foreground)",
} as const;

/**
 * The cap line's SVG path, from the chart's own scales. Each month's cap spans
 * its whole column, so a lone month has a line too, and the line steps at the
 * column's edge where the cap changed. A month with no budget breaks it, as
 * does one a scale can't place.
 */
export function capLinePath(
  months: readonly BudgetChartMonth[],
  x: ScaleFunction,
  y: ScaleFunction
): string {
  let path = "";
  let joined = false;
  for (const { month, cap } of months) {
    const start = x(month, { position: "start" });
    const end = x(month, { position: "end" });
    const top = cap === null ? undefined : y(cap);
    if (start === undefined || end === undefined || top === undefined) {
      joined = false;
      continue;
    }
    path += `${joined ? "L" : "M"}${start},${top}L${end},${top}`;
    joined = true;
  }
  return path;
}

/**
 * Which side of its line a period switch's label goes on: the one with more
 * room. It goes by pixels, not by column, since the axis takes the chart's left
 * edge and a middle column can start left of center.
 */
export function switchLabelSide(x: number, chartWidth: number): "left" | "right" {
  return x > chartWidth / 2 ? "left" : "right";
}
