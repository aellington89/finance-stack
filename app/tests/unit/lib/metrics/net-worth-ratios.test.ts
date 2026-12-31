import { describe, it, expect } from "vitest";
import { netWorthRatios } from "@/lib/metrics/net-worth-ratios";

// Issue #712: Summary's three gauges. Debt is negative, as in the ledger.
describe("netWorthRatios", () => {
  it("gives assets and equity per dollar of debt, and the percent owned, to two decimals", () => {
    expect(
      netWorthRatios({ totalAssets: 1000, totalLiabilities: -300, netWorth: 700 })
    ).toEqual({ assetsPerDebt: 3.33, ownedAssetsPercent: 70, equityPerDebt: 2.33 });
  });

  it("gives 0 per dollar of debt when there's none", () => {
    expect(
      netWorthRatios({ totalAssets: 1000, totalLiabilities: 0, netWorth: 1000 })
    ).toEqual({ assetsPerDebt: 0, ownedAssetsPercent: 100, equityPerDebt: 0 });
  });

  it("gives 0% owned when there are no assets", () => {
    expect(
      netWorthRatios({ totalAssets: 0, totalLiabilities: -300, netWorth: -300 })
    ).toEqual({ assetsPerDebt: 0, ownedAssetsPercent: 0, equityPerDebt: -1 });
  });

  it("gives 0% owned when the assets are overdrawn, not a percent of a negative", () => {
    expect(
      netWorthRatios({ totalAssets: -100, totalLiabilities: -400, netWorth: -500 })
    ).toEqual({ assetsPerDebt: -0.25, ownedAssetsPercent: 0, equityPerDebt: -1.25 });
  });

  it("divides by a debt of one cent", () => {
    expect(
      netWorthRatios({ totalAssets: 0.02, totalLiabilities: -0.01, netWorth: 0.01 })
    ).toEqual({ assetsPerDebt: 2, ownedAssetsPercent: 50, equityPerDebt: 1 });
  });

  it("divides by assets of one cent", () => {
    expect(
      netWorthRatios({ totalAssets: 0.01, totalLiabilities: -0.02, netWorth: -0.01 })
    ).toEqual({ assetsPerDebt: 0.5, ownedAssetsPercent: -100, equityPerDebt: -0.5 });
  });

  it("goes negative with net worth", () => {
    expect(
      netWorthRatios({ totalAssets: 200, totalLiabilities: -250, netWorth: -50 })
    ).toEqual({ assetsPerDebt: 0.8, ownedAssetsPercent: -25, equityPerDebt: -0.2 });
  });

  it("rounds an exact half of a hundredth of a percent up, where pct() gives 29.6", () => {
    const { ownedAssetsPercent } = netWorthRatios({
      totalAssets: 200,
      totalLiabilities: -140.79,
      netWorth: 59.21,
    });
    expect(ownedAssetsPercent).toBe(29.61);
  });
});
