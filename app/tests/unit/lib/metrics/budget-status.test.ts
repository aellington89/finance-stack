import { describe, it, expect } from "vitest";
import { budgetStatus } from "@/lib/metrics/budget-status";

// Issue #543: a budget's figures against its cap.
describe("budgetStatus", () => {
  it("is under at 80% and below, labelled with the whole percent", () => {
    expect(budgetStatus(80, 100)).toEqual({
      percent: 80,
      percentLabel: "80%",
      remaining: 20,
      overBy: 0,
      state: "under",
    });
  });

  it("is near above 80% and up to the cap (AC4)", () => {
    expect(budgetStatus(80.01, 100).state).toBe("near");
    expect(budgetStatus(80.5, 100)).toMatchObject({ percent: 80.5, percentLabel: "80%", state: "near" });
  });

  it("reads 100% only exactly at the cap, which isn't over (AC4)", () => {
    expect(budgetStatus(100, 100)).toEqual({
      percent: 100,
      percentLabel: "100%",
      remaining: 0,
      overBy: 0,
      state: "near",
    });
    expect(budgetStatus(99.95, 100).percentLabel).toBe("99%");
    expect(budgetStatus(599.7, 600).percentLabel).toBe("99%");
  });

  it("rounds up once over the cap, so the label never reads 100% beside an overage (AC4)", () => {
    expect(budgetStatus(100.01, 100)).toMatchObject({ percentLabel: "101%", state: "over" });
    expect(budgetStatus(600.5, 600)).toMatchObject({
      percentLabel: "101%",
      remaining: 0,
      overBy: 0.5,
      state: "over",
    });
  });

  it("works in whole cents, so no float error reaches a figure", () => {
    // actualCents / capCents * 100 would give 28.999999999999996, and "28%".
    expect(budgetStatus(29, 100)).toMatchObject({ percent: 29, percentLabel: "29%" });
    expect(budgetStatus(472.1, 600)).toMatchObject({ remaining: 127.9, overBy: 0 });
    expect(budgetStatus(672.4, 600)).toMatchObject({ remaining: 0, overBy: 72.4 });
  });

  it("gives the real percent past the gauge's end (AC5)", () => {
    expect(budgetStatus(212, 100)).toMatchObject({ percent: 212, percentLabel: "212%", state: "over" });
  });

  it("reads 0% when refunds exceed spending, with the whole cap and more left (AC6)", () => {
    expect(budgetStatus(-20, 600)).toEqual({
      percent: 0,
      percentLabel: "0%",
      remaining: 620,
      overBy: 0,
      state: "under",
    });
  });
});
