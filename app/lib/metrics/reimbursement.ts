/**
 * What's still owed for work expenses, and the percent paid back (Issue #712).
 * Both totals are positive. More paid back than spent gives a negative net and
 * a rate over 100.
 *
 * The rate is 0 when there were no expenses. It isn't rounded: the screen
 * rounds it once, to one decimal.
 */
export function reimbursement({
  totalWorkExpenses,
  totalReimbursements,
}: {
  totalWorkExpenses: number;
  totalReimbursements: number;
}): { netUnreimbursed: number; rate: number } {
  return {
    netUnreimbursed: totalWorkExpenses - totalReimbursements,
    rate: totalWorkExpenses > 0 ? (totalReimbursements / totalWorkExpenses) * 100 : 0,
  };
}
