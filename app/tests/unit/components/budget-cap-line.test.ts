import { describe, it, expect } from "vitest";
import type { ScaleFunction } from "recharts";
import type { BudgetChartMonth } from "@/components/accounting/budget-chart-view";
import {
  BUDGET_CHART_COLORS,
  capLinePath,
  switchLabelSide,
} from "@/components/charts/budget-cap-line";
import {
  contrast,
  hexToRgb,
  oklchToRgb,
  themeBlock,
  token,
  type Rgb,
} from "../../support/color-contrast";

// Issue #560: what the month-by-month budget chart draws over its bars.

/** January 2026 on, one month per cap; `null` is a month with no budget. */
const months = (...caps: (number | null)[]): BudgetChartMonth[] =>
  caps.map((cap, i) => {
    const month = `2026-0${i + 1}`;
    return cap === null
      ? { month, period: null, spent: null, cap, overBy: null }
      : { month, period: "month", spent: 0, cap, overBy: 0 };
  });

/** Columns 10 px wide from x = 100; it can't place a month after September. */
const x: ScaleFunction = (month, { position = "start" } = {}) => {
  const column = ["start", "middle", "end"].indexOf(position) / 2;
  const index = Number(String(month).slice(5)) - 1;
  return index < 9 ? 100 + 10 * (index + column) : undefined;
};
/** A dollar a pixel, down from y = 1000. */
const y: ScaleFunction = (cap) => 1000 - Number(cap);

describe("capLinePath (#560 AC3)", () => {
  it.each([
    ["one cap across every column", [600, 600, 600], "M100,400L110,400L110,400L120,400L120,400L130,400"],
    ["a step up at the column's edge", [600, 800], "M100,400L110,400L110,200L120,200"],
    ["a step down at the column's edge", [800, 600], "M100,200L110,200L110,400L120,400"],
    ["a lone month across its whole column", [600], "M100,400L110,400"],
    ["nothing in a gap at either end", [null, 600, null], "M110,400L120,400"],
    ["a break at a gap between two months", [600, null, 600], "M100,400L110,400M120,400L130,400"],
    ["nothing with no budget at all", [null, null], ""],
  ])("draws %s", (_, caps, path) => {
    expect(capLinePath(months(...caps), x, y)).toBe(path);
  });

  it("stays joined where the period switches", () => {
    const [monthly, yearly] = months(600, 800);
    const switched = [monthly, { ...yearly, period: "year" } as BudgetChartMonth];
    expect(capLinePath(switched, x, y)).toBe("M100,400L110,400L110,200L120,200");
  });

  it("leaves out a month a scale can't place", () => {
    const [placed] = months(600);
    const unplaced = { ...placed, month: "2026-10" };
    expect(capLinePath([unplaced, placed], x, y)).toBe("M100,400L110,400");
    expect(capLinePath([placed], x, () => undefined)).toBe("");
  });
});

describe("switchLabelSide (#560 AC10)", () => {
  it.each([
    ["left of the center", 155, "right"],
    ["at the center", 155.5, "right"],
    ["right of the center", 156, "left"],
  ])("puts the label of a line %s where there's more room", (_, line, side) => {
    expect(switchLabelSide(line, 311)).toBe(side);
  });
});

describe.each([
  ["light", ":root"],
  ["dark", ".dark"],
])("the chart's colors in the %s theme (#560 AC4)", (_, selector) => {
  /** A hex color, or the theme token a `var(--name)` names. */
  const rgb = (color: string): Rgb =>
    color.startsWith("#")
      ? hexToRgb(color)
      : oklchToRgb(token(themeBlock(selector), color.replace(/^var\(--(.+)\)$/, "$1")));
  const card = rgb("var(--card)");
  const { spent, over, cap, capOutline, switchLine } = BUDGET_CHART_COLORS;

  // WCAG AA asks for 3:1 between a graphic and what's beside it.
  it.each([
    ["a bar", spent],
    ["a bar over its cap", over],
    ["the cap line", cap],
    ["a period switch's line", switchLine],
  ])("gives %s at least 3:1 on the card", (_, color) => {
    expect(contrast(rgb(color), card)).toBeGreaterThanOrEqual(3);
  });

  // The cap line alone is under 3:1 on a bar over its cap, so it has an outline.
  it("outlines the cap line at 3:1 or more against a bar over its cap, and the line itself", () => {
    expect(contrast(rgb(capOutline), rgb(over))).toBeGreaterThanOrEqual(3);
    expect(contrast(rgb(capOutline), rgb(cap))).toBeGreaterThanOrEqual(3);
  });
});
