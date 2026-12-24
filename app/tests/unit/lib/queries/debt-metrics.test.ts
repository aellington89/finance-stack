import { describe, it, expect } from "vitest";
import {
  MIN_EFFECTIVE_APR_DAYS,
  aprBand,
  debtByApr,
  effectiveApr,
  summarizeDebtCost,
  summarizeUtilization,
  type AprBandKey,
  type CreditLine,
} from "@/lib/queries/debt-metrics";

// Issue #598. All figures are made up.

const ON = "2026-06-15";
const LATER = "2027-01-10";

describe("debtByApr", () => {
  it("gives a card that owes nothing no portions, even with a promo listed", () => {
    const promos = [{ owed: 500, apr: 0, endDate: LATER }];
    expect(debtByApr({ owed: 0, statedApr: 21.99, promos }, ON)).toEqual([]);
  });

  it("counts a card with no promo at its stated APR, or as not set without one", () => {
    expect(debtByApr({ owed: 1250.5, statedApr: 21.99, promos: [] }, ON)).toEqual([
      { owed: 1250.5, apr: 21.99 },
    ]);
    expect(debtByApr({ owed: 1250.5, statedApr: null, promos: [] }, ON)).toEqual([
      { owed: 1250.5, apr: null },
    ]);
  });

  it("counts a promo at its own APR until the day it ends", () => {
    const card = {
      owed: 3000,
      statedApr: 21.99,
      promos: [{ owed: 1800, apr: 3.99, endDate: "2026-07-01" }],
    };
    const split = [
      { owed: 1800, apr: 3.99 },
      { owed: 1200, apr: 21.99 },
    ];
    expect(debtByApr(card, "2026-06-30")).toEqual(split);
    expect(debtByApr(card, "2026-07-01")).toEqual([{ owed: 3000, apr: 21.99 }]);
    expect(debtByApr(card, "2026-08-15")).toEqual([{ owed: 3000, apr: 21.99 }]);
  });

  it("leaves the rest of the card not set when it has no stated APR", () => {
    const promos = [{ owed: 1800, apr: 0, endDate: LATER }];
    expect(debtByApr({ owed: 3000, statedApr: null, promos }, ON)).toEqual([
      { owed: 1800, apr: 0 },
      { owed: 1200, apr: null },
    ]);
  });

  it("takes what the promos exceed the card's debt by off the first ones", () => {
    const promos = [
      { owed: 1000, apr: 0, endDate: "2026-09-01" },
      { owed: 2000, apr: 4.99, endDate: LATER },
    ];
    expect(debtByApr({ owed: 2400, statedApr: 21.99, promos }, ON)).toEqual([
      { owed: 400, apr: 0 },
      { owed: 2000, apr: 4.99 },
    ]);
    // Past the whole first promo, the excess reaches the second.
    expect(debtByApr({ owed: 1500, statedApr: 21.99, promos }, ON)).toEqual([
      { owed: 1500, apr: 4.99 },
    ]);
  });

  it("puts an ended promo's balance in the rest, leaving the active one whole", () => {
    const promos = [
      { owed: 1000, apr: 0, endDate: "2026-06-01" },
      { owed: 2000, apr: 4.99, endDate: LATER },
    ];
    expect(debtByApr({ owed: 2500, statedApr: 21.99, promos }, ON)).toEqual([
      { owed: 2000, apr: 4.99 },
      { owed: 500, apr: 21.99 },
    ]);
  });

  it("works in cents, so float noise leaves no stray portion", () => {
    // 1.1 * 100 is 110.00000000000001 in floats.
    const promos = [
      { owed: 0.3, apr: 0, endDate: "2026-09-01" },
      { owed: 0.8, apr: 4.99, endDate: LATER },
    ];
    expect(debtByApr({ owed: 1.1, statedApr: 21.99, promos }, ON)).toEqual([
      { owed: 0.3, apr: 0 },
      { owed: 0.8, apr: 4.99 },
    ]);
  });
});

describe("aprBand", () => {
  it.each<[number | null, AprBandKey]>([
    [0, "zero"],
    [0.001, "under_5"],
    [4.999, "under_5"],
    [5, "5_to_10"],
    [9.999, "5_to_10"],
    [10, "10_to_20"],
    [19.999, "10_to_20"],
    [20, "20_and_over"],
    [null, "not_set"],
  ])("puts %s in %s", (apr, band) => {
    expect(aprBand(apr)).toBe(band);
  });
});

describe("summarizeDebtCost", () => {
  it("weights each APR by what is owed at it, and says how much debt that covers", () => {
    const summary = summarizeDebtCost([
      { owed: 9000, apr: 6 },
      { owed: 1000, apr: 26 },
      { owed: 2500, apr: null },
    ]);
    // (9000 × 6 + 1000 × 26) ÷ 10000. The plain average is 16.
    expect(summary.weightedApr).toBeCloseTo(8, 10);
    expect(summary.coveredDebt).toBe(10000);
    expect(summary.totalDebt).toBe(12500);
  });

  it("charges one month's interest on the covered debt, to the cent", () => {
    const { monthlyInterest } = summarizeDebtCost([
      { owed: 1234.56, apr: 21.99 }, // 22.6233...
      { owed: 8000, apr: 6.5 }, // 43.3333...
      { owed: 5000, apr: 0 },
      { owed: 700, apr: null },
    ]);
    expect(monthlyInterest).toBe(65.96);
  });

  it("rounds interest of exactly half a cent up", () => {
    // Exactly 18.325, 71.875, and 51.225.
    const interestOn = (owed: number, apr: number) =>
      summarizeDebtCost([{ owed, apr }]).monthlyInterest;
    expect(interestOn(1000, 21.99)).toBe(18.33);
    expect(interestOn(5000, 17.25)).toBe(71.88);
    expect(interestOn(3000, 20.49)).toBe(51.23);
  });

  it("has no APR or interest when no debt has an APR", () => {
    expect(summarizeDebtCost([{ owed: 700, apr: null }])).toEqual({
      weightedApr: null,
      coveredDebt: 0,
      totalDebt: 700,
      monthlyInterest: null,
      bands: [{ key: "not_set", owed: 700, percent: 100 }],
    });
    expect(summarizeDebtCost([])).toEqual({
      weightedApr: null,
      coveredDebt: 0,
      totalDebt: 0,
      monthlyInterest: null,
      bands: [],
    });
  });

  it("gives debt at 0% a figure of zero, not none", () => {
    const summary = summarizeDebtCost([{ owed: 5000, apr: 0 }]);
    expect(summary.weightedApr).toBe(0);
    expect(summary.monthlyInterest).toBe(0);
  });

  it("counts nothing for a card in credit", () => {
    const loan = debtByApr({ owed: 4000, statedApr: 6, promos: [] }, ON);
    const inCredit = debtByApr({ owed: 0, statedApr: 29.99, promos: [] }, ON);
    const summary = summarizeDebtCost([...loan, ...inCredit]);
    expect(summary).toEqual(summarizeDebtCost(loan));
    expect(summary.weightedApr).toBe(6);
  });

  it("lists the bands in order, without empty ones, as shares of all debt", () => {
    const summary = summarizeDebtCost([
      { owed: 1000, apr: null },
      { owed: 500, apr: 24.99 },
      { owed: 1500, apr: 5 },
      { owed: 1500, apr: 7.25 },
      { owed: 500, apr: 0 },
    ]);
    expect(summary.bands).toEqual([
      { key: "zero", owed: 500, percent: 10 },
      { key: "5_to_10", owed: 3000, percent: 60 },
      { key: "20_and_over", owed: 500, percent: 10 },
      { key: "not_set", owed: 1000, percent: 20 },
    ]);
  });

  it("puts one card in two bands by the promo rule", () => {
    const promos = [{ owed: 1500, apr: 3.99, endDate: LATER }];
    const card = debtByApr({ owed: 2000, statedApr: 21.99, promos }, ON);
    expect(summarizeDebtCost(card).bands).toEqual([
      { key: "under_5", owed: 1500, percent: 75 },
      { key: "20_and_over", owed: 500, percent: 25 },
    ]);
  });
});

describe("summarizeUtilization", () => {
  const line = (
    accountName: string,
    owed: number,
    limit: number,
    rest: Partial<CreditLine> = {}
  ): CreditLine => ({ accountId: 1, accountName, longTerm: false, owed, limit, ...rest });

  it("adds up what is owed, the limits, and the credit left", () => {
    const lines = [line("A", 1250.4, 5000), line("B", 0.3, 1000.1)];
    expect(summarizeUtilization(lines).overall).toEqual({
      owed: 1250.7,
      limit: 6000.1,
      available: 4749.4,
    });
  });

  it("leaves a card in credit its limit and no more", () => {
    expect(summarizeUtilization([line("In credit", 0, 2000)]).overall).toEqual({
      owed: 0,
      limit: 2000,
      available: 2000,
    });
  });

  it("doesn't take what one card is over its limit by off another's credit", () => {
    // The summed limit less the summed debt would be -$100.
    const lines = [line("Over", 1300, 1000), line("Under", 800, 1000), line("At", 500, 500)];
    expect(summarizeUtilization(lines).overall).toEqual({
      owed: 2600,
      limit: 2500,
      available: 200,
    });
  });

  it("keeps a long-term limit out of every overall figure, but lists it", () => {
    const heloc = line("HELOC", 20000, 80000, { longTerm: true });
    const card = line("Card", 500, 1000);
    expect(summarizeUtilization([heloc, card])).toEqual({
      overall: { owed: 500, limit: 1000, available: 500 },
      lines: [card, heloc],
    });
    expect(summarizeUtilization([heloc])).toEqual({ overall: null, lines: [heloc] });
  });

  it("lists the highest utilization first, then by name", () => {
    const lines = [
      line("Paid off", 0, 9000),
      line("Cedar", 500, 1000),
      line("Most owed", 3000, 10000),
      line("Birch", 1000, 2000),
      line("Over", 260, 250),
      line("Ash", 50, 100),
    ];
    const order = summarizeUtilization(lines).lines.map((l) => l.accountName);
    expect(order).toEqual(["Over", "Ash", "Birch", "Cedar", "Most owed", "Paid off"]);
    expect(lines[0].accountName).toBe("Paid off");
  });

  it("ties equal utilizations exactly, and keeps the order of equal names", () => {
    // In dollars, 0.1 / 0.3 is a hair above 1 / 3 in floats, which would put B first.
    const lines = [
      line("B", 0.1, 0.3),
      line("A", 1, 3, { accountId: 7 }),
      line("A", 2, 6, { accountId: 4 }),
    ];
    const order = summarizeUtilization(lines).lines.map((l) => [l.accountName, l.accountId]);
    expect(order).toEqual([["A", 7], ["A", 4], ["B", 1]]);
  });
});

describe("effectiveApr", () => {
  it("is the interest as a yearly percent of the average owed", () => {
    // 1% of the average in 73 days, a fifth of a year.
    const range = { interest: 25, averageOwed: 2500, days: 73 };
    expect(effectiveApr({ ...range, daysOwed: 73 })).toBeCloseTo(5, 10);
    // Days with nothing owed are already in the average: the yearly rate still goes by all 73.
    expect(effectiveApr({ ...range, daysOwed: 40 })).toBeCloseTo(5, 10);
  });

  it("needs 28 days with something owed, the shortest month", () => {
    expect(MIN_EFFECTIVE_APR_DAYS).toBe(28);
    const range = { interest: 25, averageOwed: 2500, days: 73 };
    expect(effectiveApr({ ...range, daysOwed: 27 })).toBeNull();
    expect(effectiveApr({ ...range, daysOwed: 28 })).toBeCloseTo(5, 10);
  });

  it("is absent when no interest was charged, or nothing was owed", () => {
    const month = { averageOwed: 2500, days: 31, daysOwed: 31 };
    expect(effectiveApr({ ...month, interest: 0 })).toBeNull();
    expect(effectiveApr({ ...month, interest: -4.5 })).toBeNull();
    expect(effectiveApr({ interest: 25, averageOwed: 0, days: 31, daysOwed: 0 })).toBeNull();
  });
});
