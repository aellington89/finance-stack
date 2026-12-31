import { describe, it, expect } from "vitest";
import { debtServiceShares } from "@/lib/metrics/debt-service";

// Issue #712. Interest is negative, as in the ledger, and principal is what's
// left of the payments after it.
describe("debtServiceShares", () => {
  it("gives interest, as a positive cost, and principal as percents of the payments", () => {
    expect(
      debtServiceShares({ totalPayments: 1000, interestAccrued: -250, principalPaid: 750 })
    ).toEqual({ interest: 25, principal: 75 });
  });

  it("gives null for both when there were no payments, though interest accrued", () => {
    expect(
      debtServiceShares({ totalPayments: 0, interestAccrued: -100, principalPaid: -100 })
    ).toEqual({ interest: null, principal: null });
  });

  it("divides by payments of one cent", () => {
    expect(
      debtServiceShares({ totalPayments: 0.01, interestAccrued: -0.01, principalPaid: 0 })
    ).toEqual({ interest: 100, principal: 0 });
  });

  it("gives a negative principal share when interest is more than the payments", () => {
    expect(
      debtServiceShares({ totalPayments: 100, interestAccrued: -150, principalPaid: -50 })
    ).toEqual({ interest: 150, principal: -50 });
  });

  it("leaves the rounding to the screen, so 10.045% can't round twice to 10.1%", () => {
    const { interest } = debtServiceShares({
      totalPayments: 1200,
      interestAccrued: -120.54,
      principalPaid: 1079.46,
    });
    expect(interest).toBeCloseTo(10.045, 10);
  });
});
