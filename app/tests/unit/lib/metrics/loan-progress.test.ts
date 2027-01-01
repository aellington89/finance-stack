import { describe, it, expect } from "vitest";
import { loanPace, loanPayoff, type LoanFacts } from "@/lib/metrics/loan-progress";

// Issue #600. All figures are made up. The 3 months up to 2020-07-15 start on
// 2020-04-15, 91 days before, so a start balance $448.42 further down is a pace
// of $150.00 a month once rounded, and one $298.95 further down is $100.00.

/** $10,000 owed at 6%, falling by $150.00 a month, and long past both waits. */
const loan = (overrides: Partial<LoanFacts> = {}): LoanFacts => ({
  asOf: "2020-07-15",
  balance: -10000,
  statedApr: 6,
  owingSince: "2018-01-10",
  firstFellOn: "2018-02-10",
  startBalance: -10448.42,
  ...overrides,
});

/** A loan at a pace of $100.00 a month. */
const at100 = (owed: number, overrides: Partial<LoanFacts> = {}): LoanFacts =>
  loan({ balance: -owed, startBalance: -owed - 298.95, ...overrides });

describe("loanPace", () => {
  it("is the last 3 months' net paydown per month, in whole cents", () => {
    expect(loanPace(loan())).toBe(150);
  });

  it("is negative for a debt that grew", () => {
    expect(loanPace(loan({ startBalance: -9850.53 }))).toBe(-50);
  });

  it("is never -0, which would show as -$0.00", () => {
    // A cent of growth over 91 days is -0.003 a month.
    expect(loanPace(loan({ startBalance: -9999.99 }))).toBe(0);
  });

  it("waits until the loan has owed something for 3 months", () => {
    const paidOut = (owingSince: string) => loanPace(loan({ owingSince, firstFellOn: "2020-05-10" }));
    expect(paidOut("2020-04-15")).toBe(150);
    expect(paidOut("2020-04-16")).toBeNull();
  });

  it("waits until 2 months after the debt first fell", () => {
    expect(loanPace(loan({ firstFellOn: "2020-05-15" }))).toBe(150);
    expect(loanPace(loan({ firstFellOn: "2020-05-16" }))).toBeNull();
  });

  it("counts both waits back to the last day of a shorter month", () => {
    const atMonthEnd = (asOf: string, owingSince: string, firstFellOn: string) =>
      loanPace(loan({ asOf, owingSince, firstFellOn }));
    // 3 months before May 31 is February 29.
    expect(atMonthEnd("2020-05-31", "2020-02-29", "2020-03-20")).not.toBeNull();
    expect(atMonthEnd("2020-05-31", "2020-03-01", "2020-03-20")).toBeNull();
    // 2 months before August 31 is June 30.
    expect(atMonthEnd("2020-08-31", "2020-01-10", "2020-06-30")).not.toBeNull();
    expect(atMonthEnd("2020-08-31", "2020-01-10", "2020-07-01")).toBeNull();
  });

  it("doesn't wait for a debt that has never fallen", () => {
    expect(loanPace(loan({ firstFellOn: null, startBalance: -10000 }))).toBe(0);
  });

  it("can't be measured without the day the owing started, or a start balance", () => {
    expect(loanPace(loan({ owingSince: null }))).toBeNull();
    expect(loanPace(loan({ startBalance: null }))).toBeNull();
  });
});

describe("loanPayoff", () => {
  it("is the month the debt reaches zero, with interest at the APR", () => {
    // $10,000 at 6% and $150.00 a month after interest takes 58 months.
    expect(loanPayoff(loan())).toEqual({ kind: "month", month: "2025-05", pace: 150, apr: 6 });
  });

  it("takes an APR of 0% as a rate", () => {
    // $12,000 at $500.00 a month takes 24 months.
    expect(loanPayoff(loan({ statedApr: 0, balance: -12000, startBalance: -13494.74 }))).toEqual({
      kind: "month",
      month: "2022-07",
      pace: 500,
      apr: 0,
    });
  });

  it("counts months from the last day of one into a shorter one", () => {
    // 3 months before January 31 is October 31, 92 days: $302.23 is $100.00 a month.
    const facts = at100(100, { asOf: "2020-01-31", startBalance: -402.23 });
    expect(loanPayoff(facts)).toMatchObject({ month: "2020-02", pace: 100 });
  });

  it("adds no month when the debt takes a whole number of them", () => {
    // $200.25 at 3% is $100.00 and $100.25, plus interest: 2 months exactly.
    // The logarithms give 2.00000000000008.
    expect(loanPayoff(at100(200.25, { statedApr: 3 }))).toMatchObject({ month: "2020-09" });
    expect(loanPayoff(at100(200.26, { statedApr: 3 }))).toMatchObject({ month: "2020-10" });
  });

  it("adds a month for a cent more than a whole number of them, even at a large pace", () => {
    // $14,947.44 over 91 days is $5,000.00 a month, of which a cent is 2 millionths.
    const at5000 = (owed: number) =>
      loanPayoff(loan({ statedApr: 0, balance: -owed, startBalance: -owed - 14947.44 }));
    expect(at5000(50000)).toMatchObject({ month: "2021-05", pace: 5000 });
    expect(at5000(50000.01)).toMatchObject({ month: "2021-06", pace: 5000 });
  });

  it("works from the pace as it's shown, in whole cents", () => {
    // $298.94 over 91 days is 99.997 a month, which shows as $100.00. Unrounded,
    // it would take $1,000 a hair over 10 months.
    expect(loanPayoff(at100(1000, { statedApr: 0, startBalance: -1298.94 }))).toMatchObject({
      month: "2021-05",
      pace: 100,
    });
  });

  it("is not at this pace when payments don't cover the interest", () => {
    expect(loanPayoff(loan({ startBalance: -10000 }))).toEqual({ kind: "not_at_pace", pace: 0, apr: 6 });
    expect(loanPayoff(loan({ startBalance: -9850.53 }))).toEqual({
      kind: "not_at_pace",
      pace: -50,
      apr: 6,
    });
    // A cent a month is above zero, and $5.00 at 0% takes 500 months of it.
    expect(loanPayoff(loan({ statedApr: 0, balance: -5, startBalance: -5.03 }))).toMatchObject({
      kind: "month",
      pace: 0.01,
    });
  });

  it("is not at this pace more than 600 months away", () => {
    expect(loanPayoff(at100(60000, { statedApr: 0 }))).toMatchObject({ month: "2070-07" });
    expect(loanPayoff(at100(60000.01, { statedApr: 0 }))).toEqual({
      kind: "not_at_pace",
      pace: 100,
      apr: 0,
    });
  });

  it("is too new while the pace can't be measured", () => {
    expect(loanPayoff(loan({ owingSince: "2020-04-16", firstFellOn: "2020-05-10" }))).toEqual({
      kind: "too_new",
    });
    expect(loanPayoff(loan({ firstFellOn: "2020-05-16" }))).toEqual({ kind: "too_new" });
  });

  it("asks for an APR before saying a loan is too new", () => {
    expect(loanPayoff(loan({ statedApr: null }))).toEqual({ kind: "no_apr" });
    expect(loanPayoff(loan({ statedApr: null, firstFellOn: "2020-05-16" }))).toEqual({ kind: "no_apr" });
  });

  it("is paid off once nothing is owed, whatever else is missing", () => {
    const cleared = { statedApr: null, owingSince: null, firstFellOn: null };
    expect(loanPayoff(loan({ ...cleared, balance: 0 }))).toEqual({ kind: "paid_off" });
    expect(loanPayoff(loan({ ...cleared, balance: 25 }))).toEqual({ kind: "paid_off" });
    // A cent is still owed.
    expect(loanPayoff(loan({ balance: -0.01 })).kind).not.toBe("paid_off");
  });
});
