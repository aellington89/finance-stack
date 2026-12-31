import { pct, round2 } from "@/lib/metrics/_percent";

/** Part of a type's debt: dollars in the ledger's sign, and its percent of all debt. */
export interface DebtShare {
  value: number;
  percent: number;
}

/**
 * A type's debt split in two (Issues #417 and #427): what's left on active
 * balance transfers (`promoValue`), and everything else, which is revolving.
 * `total` is all debt, not the type's, and both percents are 0 when it's zero.
 *
 * The revolving half is rounded to the cent, so float noise in the subtraction
 * can't leave a balance of a fraction of one.
 */
export function splitDebtByPromo(
  value: number,
  promoValue: number,
  total: number
): { balanceTransfer: DebtShare; revolving: DebtShare } {
  const revolving = round2(value - promoValue);
  return {
    balanceTransfer: { value: promoValue, percent: pct(promoValue, total) },
    revolving: { value: revolving, percent: pct(revolving, total) },
  };
}
