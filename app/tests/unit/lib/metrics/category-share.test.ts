import { describe, it, expect } from "vitest";
import { categoryShare } from "@/lib/metrics/category-share";

describe("categoryShare", () => {
  it("gives the amount as a percent of the total", () => {
    expect(categoryShare(600, 2400)).toBe(25);
    expect(categoryShare(2400, 2400)).toBe(100);
  });

  it("leaves the share unrounded, for the screen to round once", () => {
    expect(categoryShare(1, 3)).toBe((1 / 3) * 100);
  });

  it("gives 0 unless the total is above zero", () => {
    expect(categoryShare(0, 0)).toBe(0);
    expect(categoryShare(100, 0)).toBe(0);
    expect(categoryShare(100, -400)).toBe(0);
  });

  it("gives a share of a total as small as a cent", () => {
    expect(categoryShare(0.01, 0.01)).toBe(100);
  });
});
