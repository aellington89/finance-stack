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
import { formatCurrency } from "@/lib/format/financial";
import type { BudgetProgress } from "@/lib/queries/budgets";

interface BudgetProgressCardProps {
  /** Each budget in force today and its period's spending (`getBudgetProgress()`). */
  rows: BudgetProgress[];
  /** The current month, "December 2026" (`getBudgetMonth().label`). */
  monthLabel: string;
  /** The current year, "2026". */
  year: string;
}

/**
 * The Budget tab's spending against each cap (Issue #543): a gauge per budget,
 * most used first, with its figures under it. Over the cap says so in words
 * and an icon, not only in the gauge's red. With no budgets it renders
 * nothing, and the Budgets card's empty state covers the tab.
 */
export function BudgetProgressCard({ rows, monthLabel, year }: BudgetProgressCardProps) {
  if (rows.length === 0) return null;

  // Name only the periods that have budgets.
  const periods = [
    rows.some((r) => r.period === "month") && `Monthly budgets: ${monthLabel}.`,
    rows.some((r) => r.period === "year") && `Yearly budgets: ${year}.`,
  ].filter(Boolean);

  return (
    <Card>
      <CardHeader>
        <CardTitle>Spending vs. budget</CardTitle>
        <CardDescription>{periods.join(" ")}</CardDescription>
      </CardHeader>
      <CardContent>
        {/* role="list": with list-style none, Safari's VoiceOver drops the
            list's semantics and its count otherwise. */}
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
      </CardContent>
    </Card>
  );
}
