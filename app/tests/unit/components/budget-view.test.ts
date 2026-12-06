import { describe, it, expect } from "vitest";
import { PERIOD_LABELS, monthHasTurned } from "@/components/accounting/budget-view";

// Issue #542. The instant the database's month ends, as getBudgetMonth() gives it.
const ENDS_AT = Date.UTC(2026, 11, 1);

describe("monthHasTurned", () => {
  it("is false before the month ends", () => {
    expect(monthHasTurned(ENDS_AT, ENDS_AT - 1)).toBe(false);
  });

  it("is true from the instant it ends", () => {
    expect(monthHasTurned(ENDS_AT, ENDS_AT)).toBe(true);
    expect(monthHasTurned(ENDS_AT, ENDS_AT + 86_400_000)).toBe(true);
  });
});

describe("PERIOD_LABELS", () => {
  it("names each period as the tab shows it", () => {
    expect(PERIOD_LABELS).toEqual({ month: "Monthly", year: "Yearly" });
  });
});
