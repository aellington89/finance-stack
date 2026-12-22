import { describe, it, expect } from "vitest";
import { changeInForceOn, isCompleteDate, lastChangeDate } from "@/components/accounts/liability-terms-view";
import type { LiabilityTermsChange } from "@/lib/queries/liability-terms";

// Issue #608. All figures synthetic.

// The date a new change starts on, and the picker's max. The save refuses a
// change after the account's closed date or today.
describe("lastChangeDate", () => {
  it.each([
    ["an open account", null, "2026-12-21"],
    ["an account closed before today", "2026-03-09", "2026-03-09"],
    ["an account closed today", "2026-12-21", "2026-12-21"],
    ["an account with a closed date after today", "2027-01-05", "2026-12-21"],
  ])("gives %s its last date", (_, closedDate, expected) => {
    expect(lastChangeDate("2026-12-21", closedDate)).toBe(expected);
  });
});

// The form's copy of termsInForceOn(), so the cases are that query's
// (tests/integration/queries/liability-terms.test.ts).
describe("changeInForceOn", () => {
  // Newest first, as getLiabilityTerms() gives it.
  const history: LiabilityTermsChange[] = [
    { accountTermId: 14, effectiveOn: "2021-02-18", apr: null, creditLimit: null },
    { accountTermId: 11, effectiveOn: "2020-11-03", apr: null, creditLimit: 7500.5 },
    { accountTermId: 13, effectiveOn: "2020-08-14", apr: 24.125, creditLimit: 7500.5 },
    { accountTermId: 12, effectiveOn: "2020-05-09", apr: 21.99, creditLimit: 5000 },
  ];

  it.each([
    ["the day before the first change", "2020-05-08", null],
    ["a change's own date", "2020-05-09", 12],
    ["a date between two changes", "2020-06-20", 12],
    ["the day before the next change", "2020-08-13", 12],
    ["the next change's date", "2020-08-14", 13],
    ["a date after one value was cleared", "2020-12-01", 11],
    ["a date after both were cleared", "2026-12-21", 14],
  ])("on %s", (_, date, accountTermId) => {
    const expected = history.find((c) => c.accountTermId === accountTermId) ?? null;
    expect(changeInForceOn(history, date)).toEqual(expected);
  });

  it("gives none with no changes", () => {
    expect(changeInForceOn([], "2020-06-20")).toBeNull();
  });
});

describe("isCompleteDate", () => {
  it.each([
    ["2020-05-09", true],
    ["1900-01-01", true],
    ["1899-12-31", false],
    // A year part typed: a real date all the same.
    ["0202-05-09", false],
    ["2020-02-30", false],
    ["", false],
  ])("%j is %s", (date, expected) => {
    expect(isCompleteDate(date)).toBe(expected);
  });
});
