import { describe, it, expect } from "vitest";
import { reimbursement } from "@/lib/metrics/reimbursement";

// Issue #712. Both totals are positive.
describe("reimbursement", () => {
  it("gives what's still owed, and an unrounded percent paid back", () => {
    const { netUnreimbursed, rate } = reimbursement({
      totalWorkExpenses: 300,
      totalReimbursements: 100,
    });
    expect(netUnreimbursed).toBe(200);
    expect(rate).toBeCloseTo(100 / 3, 10);
  });

  it("gives a rate of 0 when there were no expenses, though some were paid back", () => {
    expect(reimbursement({ totalWorkExpenses: 0, totalReimbursements: 50 })).toEqual({
      netUnreimbursed: -50,
      rate: 0,
    });
  });

  it("divides by expenses of one cent", () => {
    expect(reimbursement({ totalWorkExpenses: 0.01, totalReimbursements: 0.01 })).toEqual({
      netUnreimbursed: 0,
      rate: 100,
    });
  });

  it("goes negative, and past 100%, when more was paid back than spent", () => {
    expect(reimbursement({ totalWorkExpenses: 300, totalReimbursements: 450 })).toEqual({
      netUnreimbursed: -150,
      rate: 150,
    });
  });
});
