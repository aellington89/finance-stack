import type { ReactNode } from "react";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import type { DebtCostSummary } from "@/lib/queries/debt-metrics";
import { formatAprRate, formatCurrency } from "@/lib/format/financial";

interface DebtCostCardsProps {
  /** `null` when no open liability has a stated APR, and then nothing shows. */
  cost: DebtCostSummary | null;
}

function KpiCard({
  title,
  figure,
  children,
}: {
  title: string;
  figure: string;
  children: ReactNode;
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
      </CardHeader>
      <CardContent>
        <div className="text-5xl font-bold tabular-nums tracking-tight">{figure}</div>
        <p className="mt-1 text-sm text-muted-foreground tabular-nums">{children}</p>
      </CardContent>
    </Card>
  );
}

/**
 * The Liabilities tab's second KPI row: what the debt costs (Issue #598).
 *
 * A figure is "—" when no debt has an APR, and zero when the debt is all at
 * 0%. The coverage line shows either way, since it is what explains a dash.
 */
export function DebtCostCards({ cost }: DebtCostCardsProps) {
  if (cost === null) return null;

  // One column below xl: a third of the page is too narrow for a five-figure
  // amount at 1024px, and so is half of it at 768px.
  return (
    <div className="grid gap-4 grid-cols-1 xl:grid-cols-3">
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
    </div>
  );
}
