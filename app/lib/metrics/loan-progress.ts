import { addMonths, differenceInCalendarMonths, format, parseISO, subMonths } from "date-fns";
import { debtCents, monthlyPace, monthlyRate, toCents } from "@/lib/metrics/balance-transfer-payoff";

/**
 * When a loan will be paid off, and how that compares with its maturity date:
 * the math behind the Liabilities drilldown's Loan progress card (Issue #600).
 *
 * Free of any database import, as balance-transfer-payoff.ts is, so the unit
 * project can reach every boundary directly. Dates are `YYYY-MM-DD`, and `asOf`
 * comes from Postgres, so this module never decides what "today" is. APRs are
 * percents: 6.5 is 6.5%.
 */

/** A loan on `asOf`, and what its balance history says about its payments. */
export interface LoanFacts {
  asOf: string;
  /** Ledger sign: negative is owed. */
  balance: number;
  /** The APR in force; `null` is not set. */
  statedApr: number | null;
  /**
   * The first day of the current run of owing, which starts again after a day
   * when nothing was owed. `null` when nothing is owed.
   */
  owingSince: string | null;
  /** The first day the debt fell in that run; `null` when it never has. */
  firstFellOn: string | null;
  /**
   * The balance at the end of the day 3 calendar months before `asOf`, or of the
   * last day of a shorter month, as Postgres's `asOf - interval '3 months'`
   * gives. The pace divides by the days since that day. `null` with none.
   */
  startBalance: number | null;
}

/**
 * What the card says about a loan's payoff. The two that are worked out from a
 * pace carry it and the APR, for the line that shows them.
 */
export type LoanPayoff =
  | { kind: "paid_off" }
  | { kind: "no_apr" }
  | { kind: "too_new" }
  | { kind: "not_at_pace"; pace: number; apr: number }
  /** `month` is `YYYY-MM`. */
  | { kind: "month"; month: string; pace: number; apr: number };

/** How a loan's projected payoff compares with its maturity date. */
export type LoanStatus =
  | { kind: "past_maturity" }
  | { kind: "on_track" }
  | { kind: "ahead"; months: number }
  /** `months` is `null` when the payoff is "not at this pace". */
  | { kind: "behind"; months: number | null };

/** The months of history a pace is measured over. */
const PACE_MONTHS = 3;

/**
 * The months to wait after the debt first falls. A mortgage's first payment can
 * come so late that the 3 months hold only one or two, which reads as years
 * behind.
 */
const MONTHS_AFTER_FIRST_FALL = 2;

/** A payoff further away than this is "not at this pace". */
const MAX_PAYOFF_MONTHS = 600;

/**
 * Taken off before rounding up to a whole month. A debt that takes exactly 2
 * months can come out of the logarithms as 2.00000000000008.
 */
const MONTH_EPSILON = 1e-9;

/**
 * A payoff this many months from maturity, either side, is on track. The pace is
 * scaled from days to a month, so month lengths move it: a loan at 3% to 12% APR,
 * due on the 1st to the 28th and paid exactly on schedule, projects up to 4
 * months early or late.
 */
const ON_TRACK_MONTHS = 4;

/** `months` before `date`, or the last day of a shorter month, as Postgres counts. */
const monthsBefore = (date: string, months: number): string =>
  format(subMonths(parseISO(date), months), "yyyy-MM-dd");

/**
 * A loan's net paydown per month over the last 3 months, in whole cents, so the
 * figure shown is the figure used. It is negative when the debt grew.
 *
 * `null` while it can't be measured: until the loan has owed something for all
 * of those 3 months, and for 2 months after its debt first fell. A debt that
 * has never fallen doesn't wait for that.
 */
export function loanPace(loan: LoanFacts): number | null {
  const { asOf, balance, owingSince, firstFellOn, startBalance } = loan;
  const start = monthsBefore(asOf, PACE_MONTHS);
  if (owingSince === null || owingSince > start) return null;
  if (firstFellOn !== null && firstFellOn > monthsBefore(asOf, MONTHS_AFTER_FIRST_FALL)) return null;
  const pace = monthlyPace({ startBalance, endBalance: balance, start, end: asOf, linked: [] });
  // Adding 0 turns -0, which would show as "-$0.00", into 0.
  return pace === null ? null : toCents(pace) / 100 + 0;
}

/**
 * The whole months until a debt reaches zero at `pace`, which must be above
 * zero. The pace is net of interest, so the payment is the pace plus a month's
 * interest on today's debt, as in projectedDebt(). Solving that for a debt of
 * zero gives `ln(1 + owed × r ÷ pace) ÷ ln(1 + r)`, or `owed ÷ pace` at 0%.
 */
function monthsToPayOff(balance: number, apr: number, pace: number): number {
  const r = monthlyRate(apr);
  const paces = debtCents(balance) / toCents(pace);
  const months = r === 0 ? paces : Math.log(1 + paces * r) / Math.log(1 + r);
  return Math.ceil(months - MONTH_EPSILON);
}

/**
 * A loan's projected payoff, first match wins:
 *
 * 1. Nothing is owed: paid off.
 * 2. No APR is in force: none is projected, since leaving out the interest
 *    would be years out. 0% is an APR.
 * 3. The pace can't be measured yet: too new.
 * 4. The pace is zero or less, so payments don't cover the interest, or the
 *    payoff is over 600 months away: not at this pace.
 * 5. Otherwise, the month the debt reaches zero if the pace holds.
 */
export function loanPayoff(loan: LoanFacts): LoanPayoff {
  const { asOf, balance, statedApr: apr } = loan;
  if (debtCents(balance) === 0) return { kind: "paid_off" };
  if (apr === null) return { kind: "no_apr" };
  const pace = loanPace(loan);
  if (pace === null) return { kind: "too_new" };
  if (pace <= 0) return { kind: "not_at_pace", pace, apr };
  const months = monthsToPayOff(balance, apr, pace);
  if (months > MAX_PAYOFF_MONTHS) return { kind: "not_at_pace", pace, apr };
  return { kind: "month", month: format(addMonths(parseISO(asOf), months), "yyyy-MM"), pace, apr };
}

/**
 * A loan's status against its maturity date, first match wins:
 *
 * 1. Nothing is owed, or there is no maturity date: none.
 * 2. The maturity date is on or before `asOf`: past maturity.
 * 3. The debt has never fallen in this run of owing: none. It can't be told from
 *    a loan whose first payment isn't due yet, or one just added, whose history
 *    is flat until its next payment is recorded.
 * 4. The payoff is not at this pace: behind.
 * 5. No payoff is projected: none.
 * 6. The payoff month is within 4 months of the maturity month: on track.
 * 7. Otherwise ahead or behind, by the months between them.
 *
 * `payoff` is what loanPayoff() gives for the same loan.
 */
export function loanStatus(
  loan: LoanFacts,
  payoff: LoanPayoff,
  maturityDate: string | null
): LoanStatus | null {
  if (payoff.kind === "paid_off" || maturityDate === null) return null;
  if (maturityDate <= loan.asOf) return { kind: "past_maturity" };
  if (loan.firstFellOn === null) return null;
  if (payoff.kind === "not_at_pace") return { kind: "behind", months: null };
  if (payoff.kind !== "month") return null;
  const late = differenceInCalendarMonths(parseISO(payoff.month), parseISO(maturityDate));
  if (Math.abs(late) <= ON_TRACK_MONTHS) return { kind: "on_track" };
  return late < 0 ? { kind: "ahead", months: -late } : { kind: "behind", months: late };
}
