import { addDays, addMonths, format, parseISO, subMonths } from "date-fns";
import { describe, it, expect } from "vitest";
import {
  loanPace,
  loanPayoff,
  loanStatus,
  type LoanFacts,
  type LoanPayoff,
  type LoanStatus,
} from "@/lib/metrics/loan-progress";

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

describe("loanStatus", () => {
  /** The status `facts` get, from the payoff they give. */
  const statusOf = (facts: LoanFacts, maturityDate: string | null) =>
    loanStatus(facts, loanPayoff(facts), maturityDate);

  // loan() pays off in May 2025. None of these has a payoff month.
  const neverFell = loan({ firstFellOn: null, startBalance: -10000 });
  const growing = loan({ startBalance: -9850.53 });
  const tooNew = loan({ firstFellOn: "2020-05-16" });
  const noApr = loan({ statedApr: null });

  it("is on track up to 4 calendar months either side of the maturity month", () => {
    expect(loanPayoff(loan())).toMatchObject({ month: "2025-05" });
    expect(statusOf(loan(), "2025-05-20")).toEqual({ kind: "on_track" });
    expect(statusOf(loan(), "2025-09-30")).toEqual({ kind: "on_track" });
    expect(statusOf(loan(), "2025-01-01")).toEqual({ kind: "on_track" });
  });

  it("is ahead or behind by the months between them past that", () => {
    expect(statusOf(loan(), "2025-10-01")).toEqual({ kind: "ahead", months: 5 });
    expect(statusOf(loan(), "2026-07-31")).toEqual({ kind: "ahead", months: 14 });
    expect(statusOf(loan(), "2024-12-31")).toEqual({ kind: "behind", months: 5 });
    expect(statusOf(loan(), "2023-03-01")).toEqual({ kind: "behind", months: 26 });
  });

  it("is past maturity from the maturity date on, whatever the payoff", () => {
    for (const facts of [loan(), neverFell, growing, tooNew, noApr]) {
      expect(statusOf(facts, "2020-07-15")).toEqual({ kind: "past_maturity" });
      expect(statusOf(facts, "2019-07-15")).toEqual({ kind: "past_maturity" });
      expect(statusOf(facts, "2020-07-16")).not.toEqual({ kind: "past_maturity" });
    }
  });

  it("is behind, by no number of months, when the payoff is not at this pace", () => {
    expect(statusOf(growing, "2030-01-10")).toEqual({ kind: "behind", months: null });
    const over600Months = at100(60000.01, { statedApr: 0 });
    expect(statusOf(over600Months, "2030-01-10")).toEqual({ kind: "behind", months: null });
  });

  it("has none for a debt that has never fallen, which may not be due yet", () => {
    expect(loanPayoff(neverFell)).toMatchObject({ kind: "not_at_pace", pace: 0 });
    expect(statusOf(neverFell, "2030-01-10")).toBeNull();
  });

  it("has none without a projection", () => {
    expect(statusOf(noApr, "2030-01-10")).toBeNull();
    expect(statusOf(tooNew, "2030-01-10")).toBeNull();
  });

  it("has none without a maturity date, or once nothing is owed", () => {
    expect(statusOf(loan(), null)).toBeNull();
    expect(statusOf(growing, null)).toBeNull();
    const paidOff = loan({ balance: 0, owingSince: null, firstFellOn: null });
    expect(statusOf(paidOff, "2030-01-10")).toBeNull();
    expect(statusOf(paidOff, "2019-07-15")).toBeNull();
  });
});

describe("a loan paid on schedule", () => {
  const iso = (date: Date) => format(date, "yyyy-MM-dd");

  interface Schedule {
    principal: number;
    apr: number;
    payments: number;
    openedOn: string;
    firstPaymentOn: string;
  }

  /**
   * Reads a loan on any day, when every payment is made on its due day and posts
   * with a month's interest. It matures with the last payment.
   */
  function onSchedule({ principal, apr, payments, openedOn, firstPaymentOn }: Schedule) {
    const r = apr / 100 / 12;
    const payment = Math.round((principal * 100 * r) / (1 - (1 + r) ** -payments));
    const dueOn = (i: number) => iso(addMonths(parseISO(firstPaymentOn), i));
    const maturityDate = dueOn(payments - 1);
    /** The balance at the end of `date`; `null` before the loan opened. */
    const balanceOn = (date: string): number | null => {
      if (date < openedOn) return null;
      let owed = principal * 100;
      for (let i = 0; i < payments && dueOn(i) <= date; i++) owed += Math.round(owed * r) - payment;
      return -owed / 100;
    };
    return (asOf: string): { payoff: LoanPayoff; status: LoanStatus | null } => {
      const facts: LoanFacts = {
        asOf,
        balance: balanceOn(asOf)!,
        statedApr: apr,
        owingSince: openedOn,
        firstFellOn: firstPaymentOn <= asOf ? firstPaymentOn : null,
        startBalance: balanceOn(iso(subMonths(parseISO(asOf), 3))),
      };
      const payoff = loanPayoff(facts);
      return { payoff, status: loanStatus(facts, payoff, maturityDate) };
    };
  }

  const fiveYears = { principal: 20000, apr: 7, payments: 60 };
  const thirtyYears = { principal: 300000, apr: 6.5, payments: 360 };
  const tenYears = { principal: 15000, apr: 5, payments: 120 };

  const tooNew = { payoff: { kind: "too_new" }, status: null };
  const onTrack = { payoff: { kind: "month" }, status: { kind: "on_track" } };
  const notDueYet = { payoff: { kind: "not_at_pace", pace: 0 }, status: null };

  it("is too new for its first 3 months, then on track", () => {
    const on = onSchedule({ ...fiveYears, openedOn: "2020-01-15", firstPaymentOn: "2020-02-15" });
    expect(on("2020-02-29")).toEqual(tooNew); // day 45
    expect(on("2020-03-13")).toEqual(tooNew); // day 58
    expect(on("2020-04-14")).toEqual(tooNew);
    expect(on("2020-04-15")).toMatchObject(onTrack);
  });

  it("is too new until 2 months after a late first payment, then on track", () => {
    // The first payment is 45 days after closing.
    const on = onSchedule({ ...thirtyYears, openedOn: "2020-01-16", firstPaymentOn: "2020-03-01" });
    expect(on("2020-04-16")).toEqual(tooNew); // day 91
    expect(on("2020-04-30")).toEqual(tooNew);
    expect(on("2020-05-01")).toMatchObject(onTrack);
  });

  it("has no status until a first payment that comes after 120 days", () => {
    const on = onSchedule({ ...tenYears, openedOn: "2020-01-10", firstPaymentOn: "2020-05-09" });
    expect(on("2020-04-10")).toMatchObject(notDueYet);
    expect(on("2020-05-08")).toMatchObject(notDueYet);
    expect(on("2020-05-09")).toEqual(tooNew);
    expect(on("2020-07-09")).toMatchObject(onTrack);
  });

  it("has no status when added years after it opened, until a payment is recorded", () => {
    // Its opening balance is dated on its opened date, so its history is flat.
    const on = onSchedule({ ...tenYears, openedOn: "2018-01-10", firstPaymentOn: "2020-01-15" });
    expect(on("2020-01-14")).toMatchObject(notDueYet);
    expect(on("2020-01-15")).toEqual(tooNew);
    expect(on("2020-03-15")).toMatchObject(onTrack);
  });

  it("never reads ahead or behind when new, for a payment due on the 1st to the 28th", () => {
    for (const [terms, monthsToFirst] of [[fiveYears, 1], [thirtyYears, 2]] as const) {
      for (let day = 1; day <= 28; day++) {
        const firstPayment = new Date(2020, 2, day);
        const opened = subMonths(firstPayment, monthsToFirst);
        const on = onSchedule({ ...terms, openedOn: iso(opened), firstPaymentOn: iso(firstPayment) });
        const statuses = Array.from({ length: 200 }, (_, i) => on(iso(addDays(opened, i))).status?.kind);
        expect(new Set(statuses), `due on ${iso(firstPayment)}`).toEqual(new Set([undefined, "on_track"]));
      }
    }
  });
});
