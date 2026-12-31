/**
 * Interest and principal as percents of the payments made (Issue #712), for one
 * row of the Debt Service table in the ledger's signs: payments are positive
 * and interest is negative. Interest's share is of its size, whatever its sign.
 *
 * Both are `null` when there were no payments. They aren't rounded: the screen
 * shows one decimal, and rounding to two first would turn 10.045% into 10.1%.
 */
export function debtServiceShares({
  totalPayments,
  interestAccrued,
  principalPaid,
}: {
  totalPayments: number;
  interestAccrued: number;
  principalPaid: number;
}): { interest: number | null; principal: number | null } {
  if (totalPayments === 0) return { interest: null, principal: null };
  return {
    interest: (Math.abs(interestAccrued) / totalPayments) * 100,
    principal: (principalPaid / totalPayments) * 100,
  };
}
