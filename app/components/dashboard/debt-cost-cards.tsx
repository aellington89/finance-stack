import type { ReactNode } from "react";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { budgetStatus } from "@/components/accounting/budget-view";
import { CreditLeft } from "@/components/dashboard/credit-left";
import { utilizationColor } from "@/components/dashboard/utilization-bands";
import type { CreditUtilization, DebtCostSummary } from "@/lib/queries/debt-metrics";
import { formatAprRate, formatCurrency } from "@/lib/format/financial";

interface DebtCostCardsProps {
  /** `null` when no open liability has a stated APR, and then neither cost card shows. */
  cost: DebtCostSummary | null;
  /**
   * `null` when no open liability has a limit. Its `overall` is `null` when only
   * long-term ones do. Either way, there is no utilization card.
   */
  utilization: CreditUtilization | null;
}

function KpiCard({
  title,
  figure,
  figureColor,
  children,
}: {
  title: string;
  figure: string;
  /** The card's text color when not given. */
  figureColor?: string;
  children: ReactNode;
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
      </CardHeader>
      <CardContent>
        <div
          className="text-5xl font-bold tabular-nums tracking-tight"
          style={{ color: figureColor }}
        >
          {figure}
        </div>
        <p className="mt-1 text-sm text-muted-foreground tabular-nums">{children}</p>
      </CardContent>
    </Card>
  );
}

/**
 * The Liabilities tab's second KPI row: what the debt costs, and how much of
 * the credit limits is in use (Issue #598). With neither, it renders nothing.
 *
 * A cost figure is "—" when no debt has an APR, and zero when the debt is all
 * at 0%. The coverage line shows either way, since it is what explains a dash.
 */
export function DebtCostCards({ cost, utilization }: DebtCostCardsProps) {
  const overall = utilization?.overall ?? null;
  if (cost === null && overall === null) return null;

  // One column below xl: a third of the page is too narrow for a five-figure
  // amount at 1024px, and so is half of it at 768px.
  return (
    <div className="grid gap-4 grid-cols-1 xl:grid-cols-3">
      {cost !== null && (
        <>
          <KpiCard
            title="Weighted APR"
            figure={cost.weightedApr === null ? "—" : formatAprRate(cost.weightedApr)}
          >
            Covers {formatCurrency(cost.coveredDebt)} of {formatCurrency(cost.totalDebt)}
          </KpiCard>
          <KpiCard
            title="Monthly interest"
            figure={cost.monthlyInterest === null ? "—" : formatCurrency(cost.monthlyInterest)}
          >
            Estimated, at APR ÷ 12
          </KpiCard>
        </>
      )}
      {overall !== null && <UtilizationCard overall={overall} />}
    </div>
  );
}

function UtilizationCard({ overall }: { overall: NonNullable<CreditUtilization["overall"]> }) {
  const { percent, percentLabel, overBy } = budgetStatus(overall.owed, overall.limit);
  return (
    <KpiCard
      title="Credit utilization (current liabilities)"
      figure={percentLabel}
      figureColor={utilizationColor(percent)}
    >
      {/* Not the status's own remainder: that takes what one account is over
          its limit by off what the others have available. */}
      <CreditLeft available={overall.available} overBy={overBy} />
    </KpiCard>
  );
}
