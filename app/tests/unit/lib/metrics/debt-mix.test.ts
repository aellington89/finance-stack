import { describe, it, expect } from "vitest";
import { splitDebtByPromo } from "@/lib/metrics/debt-mix";

// Issues #417 and #712. Values are in the ledger's sign, so debt is negative.
describe("splitDebtByPromo", () => {
  it("splits a type's debt, with each half's share of all debt rather than of the type", () => {
    expect(splitDebtByPromo(-3000, -1000, -9000)).toEqual({
      balanceTransfer: { value: -1000, percent: 11.11 },
      revolving: { value: -2000, percent: 22.22 },
    });
  });

  it("leaves nothing revolving when all of it is on transfers", () => {
    const { balanceTransfer, revolving } = splitDebtByPromo(-3000, -3000, -5000);
    expect(balanceTransfer).toEqual({ value: -3000, percent: 60 });
    // ===, because no dollars of a negative total is -0%, which toEqual refuses.
    expect(revolving.value === 0 && revolving.percent === 0).toBe(true);
  });

  it("rounds the revolving half to the cent, so float noise doesn't leave a balance", () => {
    // -0.1 - 0.2 is -0.30000000000000004, and the rounding gives -0 here too.
    const { revolving } = splitDebtByPromo(-0.1 - 0.2, -0.3, -100);
    expect(revolving.value === 0).toBe(true);
  });

  it("gives 0% when the total is zero, and keeps the values", () => {
    // A type's debt can be offset by another type in credit.
    expect(splitDebtByPromo(-500, -200, 0)).toEqual({
      balanceTransfer: { value: -200, percent: 0 },
      revolving: { value: -300, percent: 0 },
    });
  });
});
