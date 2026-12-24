import { describe, it, expect } from "vitest";

import {
  UTILIZATION_BANDS,
  UTILIZATION_GAUGE_MAX,
  utilizationColor,
} from "@/components/dashboard/utilization-bands";
import {
  contrast,
  oklchToRgb,
  themeBlock,
  token,
  type Rgb,
} from "../../support/color-contrast";

// Issue #657. The expected colors are written out, not read from
// UTILIZATION_BANDS, so two swapped bands fail.

describe("utilizationColor", () => {
  it.each([
    [0, "var(--utilization-none)"],
    [0.4, "var(--utilization-none)"],
    [1, "var(--utilization-low)"],
    [9, "var(--utilization-low)"],
    [9.5, "var(--utilization-low)"],
    [10, "var(--utilization-moderate)"],
    [29, "var(--utilization-moderate)"],
    [29.6, "var(--utilization-moderate)"],
    [30, "var(--utilization-elevated)"],
    [49, "var(--utilization-elevated)"],
    [49.9, "var(--utilization-elevated)"],
    [50, "var(--utilization-high)"],
    [100, "var(--utilization-high)"],
    [101, "var(--utilization-high)"],
    [212, "var(--utilization-high)"],
  ])("colors %d%% %s", (percent, color) => {
    expect(utilizationColor(percent)).toBe(color);
  });
});

describe("UTILIZATION_BANDS", () => {
  it("ends each band where the next begins, and the last at the limit", () => {
    expect(UTILIZATION_BANDS.map((band) => band.max)).toEqual([1, 10, 30, 50, 100]);
    expect(UTILIZATION_GAUGE_MAX).toBe(100);
  });
});

// --- the colors in globals.css ---------------------------------------------

/** A `--utilization-*` token, which `.dark` declares only where it differs. */
function utilizationToken(selector: string, name: string): Rgb {
  const declared = (block: string) =>
    new RegExp(`--${name}:\\s*#([0-9a-f]{6});`).exec(block)?.[1];
  const hex = declared(themeBlock(selector)) ?? declared(themeBlock(":root"));
  if (!hex) throw new Error(`globals.css has no six-digit hex --${name}`);
  return [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16)) as unknown as Rgb;
}

/** The token a band's color names, so one globals.css doesn't have throws. */
const tokenName = (color: string) => color.replace(/^var\(--(.+)\)$/, "$1");

describe.each([
  ["light", ":root"],
  ["dark", ".dark"],
])("the utilization colors in the %s theme", (_, selector) => {
  // Every colored figure is large bold text, so WCAG AA asks for 3:1.
  it.each(UTILIZATION_BANDS)("gives $color at least 3:1 on a card", ({ color }) => {
    const card = oklchToRgb(token(themeBlock(selector), "card"));
    expect(contrast(utilizationToken(selector, tokenName(color)), card)).toBeGreaterThanOrEqual(3);
  });

  it("keeps the two greens apart in lightness, not only in hue", () => {
    const low = utilizationToken(selector, "utilization-low");
    const moderate = utilizationToken(selector, "utilization-moderate");
    expect(contrast(low, moderate)).toBeGreaterThanOrEqual(1.4);
  });
});

// The light theme's dark gold passes 3:1 on a dark card too, so the contrast
// cases above don't notice when .dark loses its own yellow.
it("gives the dark theme a yellow of its own", () => {
  expect(utilizationToken(".dark", "utilization-elevated")).not.toEqual(
    utilizationToken(":root", "utilization-elevated"),
  );
});
