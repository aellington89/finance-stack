import { CircleAlert } from "lucide-react";

import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { GaugeBadge } from "@/components/charts/gauge-badge";
import {
  BUDGET_GAUGE_MAX,
  BUDGET_GAUGE_SEGMENTS,
  PERIOD_LABELS,
  budgetStatus,
  sortByUrgency,
} from "@/components/accounting/budget-view";
import { BudgetMonthNav, ThisMonthLink } from "@/components/accounting/budget-month-nav";
import { DateRangeError } from "@/components/dashboard/date-range-error";
import { formatCurrency } from "@/lib/format/financial";
import { formatMonthYear } from "@/lib/format/dates";
import type { BudgetProgress } from "@/lib/queries/budgets";

/** What the card shows for its month: the figures, or why it can't show it. */
export type BudgetProgressState =
  | { kind: "figures"; rows: BudgetProgress[] }
  | { kind: "error"; message: string };

interface BudgetProgressCardProps {
  /**
   * Each budget in force in `month` and its spending
   * (`getBudgetProgress()` or `getBudgetProgressThrough()`), or the error
   * `parseBudgetMonth()` gave for the `month` in the URL.
   */
  state: BudgetProgressState;
  /** The month shown, `YYYY-MM`. */
  month: string;
  /** The current month, `YYYY-MM` (`getBudgetMonth()`). */
  current: string;
  /** The earliest month with a budget change (`getEarliestBudgetMonth()`); `null` with none. */
  earliest: string | null;
}

/**
 * The Budget tab's spending against each cap (Issue #543): a gauge per budget,
 * most used first, with its figures under it. Over the cap says so in words
 * and an icon, not only in the gauge's red.
 *
 * Month controls under the title page back to the earliest budget change
 * (Issue #544). An earlier month shows how it stood at its end: a monthly
 * budget on the month, a yearly one on January 1 through the month's last
 * day, and the description names both windows. A month with no budget in
 * force says so and keeps the controls. With no budget ever set, the card
 * renders nothing, and the list's empty state covers the tab.
 */
export function BudgetProgressCard({ state, month, current, earliest }: BudgetProgressCardProps) {
  if (earliest === null) return null;

  const label = formatMonthYear(`${month}-01`);

  if (state.kind === "error") {
    return (
      <Card>
        <CardHeader>
          <CardTitle>Spending vs. budget</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <DateRangeError title="That month can't be shown" message={state.message} />
          <ThisMonthLink current={current} />
        </CardContent>
      </Card>
    );
  }

  const { rows } = state;
  const isCurrent = month === current;
  const year = month.slice(0, 4);
  // A yearly budget's window: the whole year on the current month (#543), its
  // year to date on an earlier one.
  const yearWindow = isCurrent
    ? year
    : month.endsWith("-01")
      ? label
      : `January–${label}`;
  // Name only the periods that have budgets.
  const periods = [
    rows.some((r) => r.period === "month") && `Monthly budgets: ${label}.`,
    rows.some((r) => r.period === "year") && `Yearly budgets: ${yearWindow}.`,
  ].filter(Boolean);

  return (
    <Card>
      <CardHeader>
        <CardTitle>Spending vs. budget</CardTitle>
        <BudgetMonthNav month={month} current={current} earliest={earliest} />
        {rows.length > 0 && <CardDescription>{periods.join(" ")}</CardDescription>}
      </CardHeader>
      <CardContent>
        {rows.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            {isCurrent
              ? `No budgets are in force in ${label}.`
              : `No budgets were in force in ${label}.`}
          </p>
        ) : (
          // role="list": with list-style none, Safari's VoiceOver drops the
          // list's semantics and its count otherwise.
          <ul role="list" className="flex flex-wrap justify-evenly gap-6">
            {sortByUrgency(rows).map((row) => {
              const status = budgetStatus(row.actual, row.cap);
              return (
                <li
                  key={row.transactionCategoryId}
                  className="flex flex-col items-center gap-1 text-sm"
                >
                  {/* The unrounded percent drives the color, so 80.5 % is
                      yellow while its label reads "80%". */}
                  <GaugeBadge
                    title={row.category}
                    label={status.percentLabel}
                    value={status.percent}
                    min={0}
                    max={BUDGET_GAUGE_MAX}
                    segments={BUDGET_GAUGE_SEGMENTS}
                  />
                  <span className="tabular-nums text-muted-foreground">
                    {`${formatCurrency(row.actual)} of ${formatCurrency(row.cap)} · ${PERIOD_LABELS[row.period]}`}
                  </span>
                  {status.state === "over" ? (
                    <span className="flex items-center gap-1 font-medium tabular-nums text-destructive">
                      <CircleAlert className="size-4" aria-hidden="true" />
                      <span>{`Over by ${formatCurrency(status.overBy)}`}</span>
                    </span>
                  ) : (
                    <span className="tabular-nums text-muted-foreground">
                      {`${formatCurrency(status.remaining)} left`}
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
