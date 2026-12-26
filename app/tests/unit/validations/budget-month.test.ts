import { describe, it, expect } from "vitest";
import { parseBudgetMonth, shiftMonth } from "@/lib/validations/budget-month";

// Issues #544 and #555: the Budget tab's `month` search parameter. The bounds
// are the month getBudgetMonth() read and the month of the earliest change to
// a budget or to the total.
const bounds = { current: "2026-12", earliest: "2026-03" };
const RANGE = "Choose a month from March 2026 to December 2026.";

describe("parseBudgetMonth (AC5)", () => {
  it.each(["2026-03", "2026-11"])("accepts the earlier month %s as itself", (month) => {
    expect(parseBudgetMonth(month, bounds)).toEqual({ ok: true, month });
  });

  it.each([undefined, "", "2026-12"])(
    "reads %s as the current month, which is no parameter",
    (raw) => {
      expect(parseBudgetMonth(raw, bounds)).toEqual({ ok: true, month: null });
    }
  );

  it("takes an array's first value", () => {
    expect(parseBudgetMonth(["2026-05", "banana"], bounds)).toEqual({ ok: true, month: "2026-05" });
    expect(parseBudgetMonth(["banana", "2026-05"], bounds)).toEqual({ ok: false, error: RANGE });
  });

  it.each(["2026-13", "2026-00", "2026-1", "2026-02-01", "banana", " 2026-05", "2026-05 "])(
    "rejects %s, which isn't a real YYYY-MM",
    (raw) => {
      expect(parseBudgetMonth(raw, bounds)).toEqual({ ok: false, error: RANGE });
    }
  );

  it("rejects a month after the current one", () => {
    expect(parseBudgetMonth("2027-01", bounds)).toEqual({ ok: false, error: RANGE });
  });

  it("rejects a month before the earliest change, and accepts the earliest itself", () => {
    expect(parseBudgetMonth("2026-02", bounds)).toEqual({ ok: false, error: RANGE });
    expect(parseBudgetMonth("2026-03", bounds)).toEqual({ ok: true, month: "2026-03" });
  });

  it("says there's no earlier month when the earliest change is this month's", () => {
    const thisMonthOnly = { current: "2026-12", earliest: "2026-12" };
    const none = { ok: false, error: "There are no earlier months with a budget or total." };
    expect(parseBudgetMonth("2026-11", thisMonthOnly)).toEqual(none);
    expect(parseBudgetMonth("banana", thisMonthOnly)).toEqual(none);
    expect(parseBudgetMonth("2026-12", thisMonthOnly)).toEqual({ ok: true, month: null });
  });

  it("treats an earliest change after the current month as no earlier month", () => {
    // The app never writes a later month's change, but a hand-inserted one could.
    const ahead = { current: "2026-12", earliest: "2027-02" };
    expect(parseBudgetMonth("2027-01", ahead)).toEqual({
      ok: false,
      error: "There are no earlier months with a budget or total.",
    });
    expect(parseBudgetMonth(undefined, ahead)).toEqual({ ok: true, month: null });
  });

  it.each(["2026-11", "banana", "2027-01", ["2026-05", "x"]])(
    "ignores %s with no budget history, so the card stays hidden",
    (raw) => {
      expect(parseBudgetMonth(raw, { current: "2026-12", earliest: null })).toEqual({
        ok: true,
        month: null,
      });
    }
  );

  it("names a January–December range across years", () => {
    expect(parseBudgetMonth("2024-12", { current: "2026-01", earliest: "2025-01" })).toEqual({
      ok: false,
      error: "Choose a month from January 2025 to January 2026.",
    });
  });
});

// Issue #544: the month controls' ‹ and › targets, worked on the string.
describe("shiftMonth", () => {
  it("moves a month either way within a year", () => {
    expect(shiftMonth("2026-05", 1)).toBe("2026-06");
    expect(shiftMonth("2026-05", -1)).toBe("2026-04");
    expect(shiftMonth("2026-09", 1)).toBe("2026-10");
  });

  it("turns the year at both ends", () => {
    expect(shiftMonth("2026-12", 1)).toBe("2027-01");
    expect(shiftMonth("2026-01", -1)).toBe("2025-12");
  });

  it("moves a whole year, and nowhere for 0", () => {
    expect(shiftMonth("2026-03", 12)).toBe("2027-03");
    expect(shiftMonth("2026-03", -12)).toBe("2025-03");
    expect(shiftMonth("2026-03", 0)).toBe("2026-03");
  });
});
