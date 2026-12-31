/** How a budget stands against its cap (Issue #543). */
export interface BudgetStatus {
  /** Percent of the cap used, unrounded and floored at 0: the gauge's value. */
  percent: number;
  /** The whole percent, rounded toward the cap: "100%" only exactly at it. */
  percentLabel: string;
  /** What's left under the cap; 0 once over it. */
  remaining: number;
  /** How far over the cap; 0 at or under it. */
  overBy: number;
  /** `near` above 80 % and up to the cap, `over` strictly past it. */
  state: "under" | "near" | "over";
}

/**
 * A budget's figures from its period's spending and its cap. Everything is
 * worked in whole cents, multiplied before dividing, so $29.00 of $100.00 is
 * exactly 29 and $472.10 of $600.00 leaves exactly $127.90.
 *
 * The label rounds down at or under the cap and up over it, so it never reads
 * "100%" beside "Over by $0.50". The state's bounds match GaugeBadge's
 * inclusive segment bounds, so a budget at exactly 80 % is green in both.
 *
 * The cap is always above zero, so there's no case for a zero one: CHECK
 * constraints on budget_caps, budget_totals and account_terms refuse it.
 */
export function budgetStatus(actual: number, cap: number): BudgetStatus {
  const actualCents = Math.round(actual * 100);
  const capCents = Math.round(cap * 100);
  const percent = (Math.max(0, actualCents) * 100) / capCents;
  const rounded = percent <= 100 ? Math.floor(percent) : Math.ceil(percent);
  return {
    percent,
    percentLabel: `${rounded}%`,
    remaining: Math.max(0, capCents - actualCents) / 100,
    overBy: Math.max(0, actualCents - capCents) / 100,
    state: percent > 100 ? "over" : percent > 80 ? "near" : "under",
  };
}
