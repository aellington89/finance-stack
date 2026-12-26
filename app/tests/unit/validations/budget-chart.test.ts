import { describe, it, expect } from "vitest";
import { budgetChartSpan } from "@/lib/validations/budget-chart";

// Issue #560: the months the Budget tab's chart covers, from its date range.
// The bounds are the month getBudgetMonth() read and the month of the earliest
// change to a category budget, 22 months before it unless a test says otherwise.
const bounds = { current: "2026-12", earliest: "2025-02" };
const span = (from: string, to: string) => ({ ok: true, from, to });
const refused = (error: string) => ({ ok: false, error });

describe("budgetChartSpan with no range (AC5)", () => {
  it("covers the current month and the 11 before it", () => {
    expect(budgetChartSpan({}, bounds)).toEqual(span("2026-01", "2026-12"));
  });

  it("covers 12 months across a year's turn", () => {
    expect(budgetChartSpan({}, { current: "2026-03", earliest: "2024-01" })).toEqual(
      span("2025-04", "2026-03")
    );
  });

  it.each([
    ["before the 12 months", "2025-12", "2026-01"],
    ["in the first of them", "2026-01", "2026-01"],
    ["in the second", "2026-02", "2026-02"],
    ["this month", "2026-12", "2026-12"],
  ])("starts no earlier than an earliest change %s", (_, earliest, from) => {
    expect(budgetChartSpan({}, { current: "2026-12", earliest })).toEqual(span(from, "2026-12"));
  });

  it("reads empty dates as none", () => {
    expect(budgetChartSpan({ dateFrom: "", dateTo: "" }, bounds)).toEqual(
      span("2026-01", "2026-12")
    );
  });
});

describe("budgetChartSpan with a range (AC6)", () => {
  it.each([
    ["mid-month days", "2026-03-15", "2026-06-10", "2026-03", "2026-06"],
    ["a month's last day to another's first", "2026-05-31", "2026-07-01", "2026-05", "2026-07"],
    ["a single day", "2026-08-20", "2026-08-20", "2026-08", "2026-08"],
  ])("snaps %s to whole months", (_, dateFrom, dateTo, from, to) => {
    expect(budgetChartSpan({ dateFrom, dateTo }, bounds)).toEqual(span(from, to));
  });

  it.each([
    ["the current month", "2026-10-05", "2027-02-10", "2026-10", "2026-12"],
    ["the earliest change", "2024-06-05", "2025-04-10", "2025-02", "2025-04"],
    ["both", "2024-06-05", "2027-02-10", "2025-02", "2026-12"],
  ])("is cut at %s", (_, dateFrom, dateTo, from, to) => {
    expect(budgetChartSpan({ dateFrom, dateTo }, bounds)).toEqual(span(from, to));
  });

  // Each span is longer than 12 months, so the default can't pass for it.
  it("runs from a start alone through the current month", () => {
    expect(budgetChartSpan({ dateFrom: "2025-05-20" }, bounds)).toEqual(span("2025-05", "2026-12"));
  });

  it("runs from the earliest change to an end alone", () => {
    expect(budgetChartSpan({ dateTo: "2026-06-10" }, bounds)).toEqual(span("2025-02", "2026-06"));
  });

  it("takes an array's first value", () => {
    expect(
      budgetChartSpan({ dateFrom: ["2026-03-15", "banana"], dateTo: ["2026-04-15", "x"] }, bounds)
    ).toEqual(span("2026-03", "2026-04"));
  });
});

// The rule behind AC8: the card shows the error in place of the chart.
describe("budgetChartSpan with a range that can't be shown", () => {
  const MONTHS = "Choose dates from February 2025 to December 2026.";

  it.each([{ dateFrom: "2026-02-30" }, { dateTo: "banana" }])("refuses a bad date: %o", (params) => {
    expect(budgetChartSpan(params, bounds)).toEqual(
      refused("Date must be a valid date in YYYY-MM-DD format")
    );
  });

  it("refuses a start after its end, even in the same month", () => {
    expect(budgetChartSpan({ dateFrom: "2026-05-20", dateTo: "2026-05-10" }, bounds)).toEqual(
      refused("Start date must be on or before the end date")
    );
  });

  it.each([
    { dateFrom: "2027-01-01", dateTo: "2027-02-28" },
    { dateFrom: "2027-01-01" },
    { dateFrom: "2024-06-01", dateTo: "2025-01-31" },
    { dateTo: "2025-01-31" },
  ])("names the months it can show, for one outside them: %o", (params) => {
    expect(budgetChartSpan(params, bounds)).toEqual(refused(MONTHS));
  });

  // The inside of the limits the cases above are just outside.
  it("shows the last day of the current month, and the first of the earliest", () => {
    expect(budgetChartSpan({ dateFrom: "2026-12-31" }, bounds)).toEqual(span("2026-12", "2026-12"));
    expect(budgetChartSpan({ dateTo: "2025-02-01" }, bounds)).toEqual(span("2025-02", "2025-02"));
  });

  it("names the one month there is when the earliest change is this month's", () => {
    expect(
      budgetChartSpan({ dateTo: "2026-11-30" }, { current: "2026-12", earliest: "2026-12" })
    ).toEqual(refused("Choose dates in December 2026."));
  });

  it("reads an earliest change after the current month as this month's", () => {
    // The app never writes a later month's change, but a hand-inserted one could.
    const ahead = { current: "2026-12", earliest: "2027-02" };
    expect(budgetChartSpan({}, ahead)).toEqual(span("2026-12", "2026-12"));
    expect(budgetChartSpan({ dateFrom: "2027-02-01" }, ahead)).toEqual(
      refused("Choose dates in December 2026.")
    );
  });
});
