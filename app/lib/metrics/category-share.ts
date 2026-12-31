/**
 * A category's amount as a percent of all categories' total, unrounded, so the
 * screen rounds it once (Issue #712). A total that isn't above zero gives 0.
 */
export function categoryShare(amount: number, total: number): number {
  return total > 0 ? (amount / total) * 100 : 0;
}
