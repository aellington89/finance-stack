import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import type { LiabilityTerms } from "@/lib/queries/liability-terms";
import { formatApr, formatCurrency } from "@/lib/format/financial";
import { formatLongDate } from "@/lib/format/dates";

interface RatesAndLimitsCardProps {
  /** The terms in force today and every change, newest first (`getLiabilityTerms()`). */
  terms: LiabilityTerms;
}

/** A value as its format writes it. Zero is a value: a 0% APR is set. */
const shown = (value: number | null, format: (n: number) => string): string =>
  value === null ? "Not set" : format(value);

/**
 * The account edit page's Rates and limits section (Issue #608), for liability
 * accounts only: the APR and credit limit in force today, and the dated
 * changes behind them (ADR 0011).
 */
export function RatesAndLimitsCard({ terms: { inForce, history } }: RatesAndLimitsCardProps) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Rates and limits</CardTitle>
      </CardHeader>
      <CardContent>
        {/* No history, not no terms in force: terms that were cleared keep their list. */}
        {history.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            No rates or limits yet. Add the APR and, for a card or line of credit, its limit.
          </p>
        ) : (
          // wrap-anywhere: a long limit has no space to break at.
          <div className="space-y-4 text-sm wrap-anywhere">
            <div className="space-y-2">
              <p className="text-muted-foreground">In force today</p>
              <dl className="grid gap-x-4 gap-y-2 sm:grid-cols-2">
                <div>
                  <dt className="text-xs text-muted-foreground">APR</dt>
                  <dd className="font-medium">{shown(inForce?.apr ?? null, formatApr)}</dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">Credit limit</dt>
                  <dd className="font-medium">{shown(inForce?.creditLimit ?? null, formatCurrency)}</dd>
                </div>
              </dl>
            </div>
            {/* role="list": with list-style none, Safari's VoiceOver drops the
                list's semantics otherwise. */}
            <ul role="list" className="divide-y border-t" aria-label="Rate and limit changes">
              {history.map((change) => (
                <li key={change.accountTermId} className="space-y-0.5 py-2">
                  <div className="font-medium">{formatLongDate(change.effectiveOn)}</div>
                  <div className="text-xs text-muted-foreground">
                    APR {shown(change.apr, formatApr)}
                    {" · "}
                    Credit limit {shown(change.creditLimit, formatCurrency)}
                  </div>
                </li>
              ))}
            </ul>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
