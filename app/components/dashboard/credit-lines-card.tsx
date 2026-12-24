import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { budgetStatus } from "@/components/accounting/budget-view";
import { GaugeBadge } from "@/components/charts/gauge-badge";
import { CreditLeft } from "@/components/dashboard/credit-left";
import {
  UTILIZATION_BANDS,
  UTILIZATION_GAUGE_MAX,
  utilizationColor,
} from "@/components/dashboard/utilization-bands";
import type { CreditLine } from "@/lib/queries/debt-metrics";
import { formatCurrency } from "@/lib/format/financial";

interface CreditLinesCardProps {
  /** Every account with a limit, in the order to show it (`getCreditUtilization()`). */
  lines: CreditLine[];
}

/**
 * The Liabilities tab's credit in use (Issue #598): a gauge per account with a
 * limit, colored by its utilization band (Issue #657), with its figures under
 * it. Long-term accounts come after the others, in a list that says the Credit
 * utilization card leaves them out. With no limits, the card renders nothing.
 */
export function CreditLinesCard({ lines }: CreditLinesCardProps) {
  if (lines.length === 0) return null;

  const current = lines.filter((line) => !line.longTerm);
  const longTerm = lines.filter((line) => line.longTerm);

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-sm font-medium">Cards and lines</CardTitle>
      </CardHeader>
      <CardContent className="space-y-6">
        {current.length > 0 && <GaugeList lines={current} />}
        {longTerm.length > 0 && (
          <div className="space-y-4">
            {/* With no current account, there's no Credit utilization card to name. */}
            <h2 className="text-xs font-semibold">
              {current.length > 0 ? "Long-term, not counted in Credit utilization" : "Long-term"}
            </h2>
            <GaugeList lines={longTerm} />
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function GaugeList({ lines }: { lines: CreditLine[] }) {
  return (
    // role="list": with list-style none, Safari's VoiceOver drops the list's
    // semantics and its count otherwise.
    <ul role="list" className="flex flex-wrap justify-evenly gap-6">
      {lines.map((line) => {
        const status = budgetStatus(line.owed, line.limit);
        return (
          <li key={line.accountId} className="flex flex-col items-center gap-1 text-sm">
            <GaugeBadge
              title={line.accountName}
              label={status.percentLabel}
              value={status.percent}
              min={0}
              max={UTILIZATION_GAUGE_MAX}
              segments={UTILIZATION_BANDS}
              labelColor={utilizationColor(status.percent)}
            />
            <span className="tabular-nums text-muted-foreground">
              {`${formatCurrency(line.owed)} of ${formatCurrency(line.limit)}`}
            </span>
            <CreditLeft available={status.remaining} overBy={status.overBy} />
          </li>
        );
      })}
    </ul>
  );
}
