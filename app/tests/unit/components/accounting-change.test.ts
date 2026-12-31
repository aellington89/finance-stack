import { describe, it, expect } from "vitest";
import { accountingChange } from "@/components/dashboard/accounting-change";

describe("accountingChange", () => {
  it("reads a rise as up, against the previous amount", () => {
    expect(accountingChange(500, 400, "Nov 2026")).toEqual({
      percent: 25,
      direction: "up",
      label: "vs. Nov 2026: $400.00",
    });
  });

  // The percent keeps the change's sign; the card shows its size.
  it("reads a fall as down", () => {
    expect(accountingChange(400, 500, "Nov 2026")).toEqual({
      percent: -20,
      direction: "down",
      label: "vs. Nov 2026: $500.00",
    });
  });

  // Issue #712: the change from nothing is undefined, as in the performance
  // tables. It used to read as a rise of 100%.
  it("has no percent from a previous amount of zero", () => {
    expect(accountingChange(500, 0, "Nov 2026")).toEqual({
      percent: null,
      direction: "up",
      label: "vs. Nov 2026: $0.00",
    });
  });

  // percentChange(0, 0) is null, which the card would show as "—".
  it.each([0, 400])("reads an unchanged %d as no change, not as unknown", (amount) => {
    expect(accountingChange(amount, amount, "Nov 2026")).toEqual({
      percent: 0,
      direction: "none",
      label: "vs. Nov 2026",
    });
  });

  it("takes the direction from the amounts when the percent rounds to zero", () => {
    expect(accountingChange(100_000.01, 100_000, "Nov 2026")).toEqual({
      percent: 0,
      direction: "up",
      label: "vs. Nov 2026: $100,000.00",
    });
  });
});
