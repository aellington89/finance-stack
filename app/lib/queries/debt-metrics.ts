import { pct } from "@/lib/queries/_percent";
import { toCents } from "@/lib/queries/balance-transfer-payoff";

/**
 * What the debt costs and how much credit is in use: the math behind the
 * Liabilities drilldown's APR, interest and utilization figures (Issue #598).
 *
 * Free of any database import, as balance-transfer-payoff.ts is, so the unit
 * project can reach every boundary directly. Amounts owed are magnitudes in
 * dollars, worked in whole cents. APRs are percents: 21.99 is 21.99%.
 */

// ── The promo rule ─────────────────────────────────────────────────────

/** What is left on one balance transfer, and its offer's terms. */
export interface PromoBalance {
  owed: number;
  apr: number;
  /** `YYYY-MM-DD`, the first day the promo no longer applies. */
  endDate: string;
}

/** Some of an account's debt, all at one APR. `null` is not set. */
export interface DebtPortion {
  owed: number;
  apr: number | null;
}

/**
 * The promo rule: an account's debt on `on` (`YYYY-MM-DD`), split by the APR
 * it is charged at. What is left on a balance transfer counts at its promo APR
 * until the promo ends, and the rest at the stated APR, or as not set without
 * one. An account that owes nothing has no portions.
 *
 * `on < endDate` is the end half of promoActiveOn() in _aggregates.ts, and its
 * one copy outside SQL. It is here so that a caller can also ask about a later
 * date than the one its promos were read for (the payoff plan, Issue #602).
 *
 * `promos` come in payoff order (byPayoffOrder). When the active ones add up
 * to more than the account owes, the excess comes off the first of them, as
 * splitCardBalance() takes it.
 */
export function debtByApr(
  card: { owed: number; statedApr: number | null; promos: readonly PromoBalance[] },
  on: string
): DebtPortion[] {
  const active = card.promos
    .filter((p) => on < p.endDate)
    .map((p) => ({ apr: p.apr, cents: toCents(p.owed) }));

  let rest = toCents(card.owed) - active.reduce((sum, p) => sum + p.cents, 0);
  for (const promo of active) {
    if (rest >= 0) break;
    const take = Math.min(promo.cents, -rest);
    promo.cents -= take;
    rest += take;
  }

  return [...active, { apr: card.statedApr, cents: rest }]
    .filter((p) => p.cents > 0)
    .map((p) => ({ owed: p.cents / 100, apr: p.apr }));
}

// ── The summary ────────────────────────────────────────────────────────

/** The APR bands, in the order they are shown. */
const APR_BANDS = [
  "zero",
  "under_5",
  "5_to_10",
  "10_to_20",
  "20_and_over",
  "not_set",
] as const;

export type AprBandKey = (typeof APR_BANDS)[number];

/** The band an APR falls in. Each is half-open, so exactly 5% is `5_to_10`. */
export function aprBand(apr: number | null): AprBandKey {
  if (apr === null) return "not_set";
  if (apr === 0) return "zero";
  if (apr < 5) return "under_5";
  if (apr < 10) return "5_to_10";
  if (apr < 20) return "10_to_20";
  return "20_and_over";
}

export interface DebtCostSummary {
  /** Unrounded. `null` when no debt has an APR; 0 when it is all at 0%. */
  weightedApr: number | null;
  /** The debt with an APR, which the two rates are worked out over. */
  coveredDebt: number;
  totalDebt: number;
  /** One month's interest on the covered debt, to the cent, at APR ÷ 12. */
  monthlyInterest: number | null;
  /** The bands with any debt, in order. `percent` is the share of all debt. */
  bands: { key: AprBandKey; owed: number; percent: number }[];
}

/** APRs are stored to three decimals, so in thousandths of a percent they're whole. */
const APR_UNITS = 1000;

/**
 * What every account's portions, from debtByApr(), cost together.
 *
 * Σ(owed × APR) is summed in whole cents and thousandths of a percent, and
 * divided once for each rate. Summing cents × monthlyRate(apr) instead can put
 * a figure that is exactly half a cent just under it, and then it rounds down.
 */
export function summarizeDebtCost(portions: readonly DebtPortion[]): DebtCostSummary {
  const byBand = new Map<AprBandKey, number>();
  let total = 0;
  let covered = 0;
  let weighted = 0;

  for (const { owed, apr } of portions) {
    const cents = toCents(owed);
    const band = aprBand(apr);
    byBand.set(band, (byBand.get(band) ?? 0) + cents);
    total += cents;
    if (apr === null) continue;
    covered += cents;
    weighted += cents * Math.round(apr * APR_UNITS);
  }

  return {
    weightedApr: covered > 0 ? weighted / covered / APR_UNITS : null,
    coveredDebt: covered / 100,
    totalDebt: total / 100,
    monthlyInterest: covered > 0 ? Math.round(weighted / (APR_UNITS * 100 * 12)) / 100 : null,
    bands: APR_BANDS.flatMap((key) => {
      const cents = byBand.get(key) ?? 0;
      return cents > 0 ? [{ key, owed: cents / 100, percent: pct(cents, total) }] : [];
    }),
  };
}

// ── Credit utilization ─────────────────────────────────────────────────

/** An account with a credit limit in force. */
export interface CreditLine {
  accountId: number;
  accountName: string;
  /** A non-current liability, which the overall figures leave out. */
  longTerm: boolean;
  owed: number;
  limit: number;
}

export interface CreditUtilization {
  /** Over the current liabilities. `null` when none of them has a limit. */
  overall: { owed: number; limit: number; available: number } | null;
  /** Every line, highest utilization first, then by name. */
  lines: CreditLine[];
}

/**
 * How much of the credit limits is in use. Utilization itself, owed ÷ limit,
 * is left to the caller, whose gauge rounds it.
 *
 * `available` adds up what is left on each account, so what one card is over
 * its limit by doesn't come off another's. It can therefore be more than the
 * summed limit less the summed debt.
 *
 * Lines at the same utilization with the same name, which accounts can share,
 * keep the order they came in.
 */
export function summarizeUtilization(lines: readonly CreditLine[]): CreditUtilization {
  // In cents, equal ratios divide to the same float, so a tie is a tie.
  const used = (line: CreditLine) => toCents(line.owed) / toCents(line.limit);
  const sorted = [...lines].sort(
    (a, b) => used(b) - used(a) || a.accountName.localeCompare(b.accountName)
  );

  const current = lines.filter((line) => !line.longTerm);
  if (current.length === 0) return { overall: null, lines: sorted };

  let owed = 0;
  let limit = 0;
  let available = 0;
  for (const line of current) {
    const owedCents = toCents(line.owed);
    const limitCents = toCents(line.limit);
    owed += owedCents;
    limit += limitCents;
    available += Math.max(0, limitCents - owedCents);
  }
  return {
    overall: { owed: owed / 100, limit: limit / 100, available: available / 100 },
    lines: sorted,
  };
}

// ── The effective APR ──────────────────────────────────────────────────

/**
 * The fewest days with something owed that an effective APR is worked out over:
 * the shortest month. Interest posts about once a month, so a week that held
 * the posting would read about four times too high. Leftover interest charged
 * after a card is paid off, and paid within days, would read in the thousands.
 */
export const MIN_EFFECTIVE_APR_DAYS = 28;

/**
 * The interest charged over `days`, as a yearly percent of the average daily
 * amount owed. `interest` is a positive magnitude: the ledger's interest rows,
 * negated. `days` counts the first and the last, and `daysOwed` is how many of
 * them ended with something owed. `null` for too few days owed, so also when
 * nothing was, or when the interest nets to zero or less.
 */
export function effectiveApr(input: {
  interest: number;
  averageOwed: number;
  days: number;
  daysOwed: number;
}): number | null {
  const { interest, averageOwed, days, daysOwed } = input;
  if (daysOwed < MIN_EFFECTIVE_APR_DAYS || interest <= 0) return null;
  return (interest / averageOwed) * (365 / days) * 100;
}
