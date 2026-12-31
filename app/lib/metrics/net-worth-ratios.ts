import { round2 } from "@/lib/metrics/_percent";

/**
 * Summary's three gauges, from one day's totals (Issue #712). Debt is negative,
 * as in the ledger. All three are rounded to two decimals.
 *
 * Both amounts per dollar of debt are 0 when there's no debt, and the percent
 * owned is 0 unless the assets are above zero.
 */
export function netWorthRatios({
  totalAssets,
  totalLiabilities,
  netWorth,
}: {
  totalAssets: number;
  totalLiabilities: number;
  netWorth: number;
}): { assetsPerDebt: number; ownedAssetsPercent: number; equityPerDebt: number } {
  const debt = Math.abs(totalLiabilities);
  return {
    assetsPerDebt: debt > 0 ? round2(totalAssets / debt) : 0,
    // Not pct(), which multiplies in two steps and can differ by 0.01 at an
    // exact half: $59.21 of $200.00 is 29.61 here, and 29.6 there.
    ownedAssetsPercent:
      totalAssets > 0 ? Math.round((netWorth / totalAssets) * 10000) / 100 : 0,
    equityPerDebt: debt > 0 ? round2(netWorth / debt) : 0,
  };
}
