import { BadgeCheck, CircleCheck, Clock, Hourglass, TriangleAlert } from "lucide-react";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type {
  BalanceTransferTrackerRow,
  TrackerStatus,
  TransferTerms,
} from "@/lib/queries/balance-transfer-payoff";
import { formatApr, formatCurrency } from "@/lib/format/financial";
import { formatLongDate } from "@/lib/format/dates";

interface BalanceTransferTrackerProps {
  rows: BalanceTransferTrackerRow[];
}

const money = (n: number | null): string => (n === null ? "—" : formatCurrency(n));

const plural = (n: number, unit: string) => `${n} ${unit}${n === 1 ? "" : "s"}`;

/** "$6,000.00 from Visa, fee $180.00": one transfer's own terms. */
function transferLine(t: TransferTerms): string {
  const fee = t.feeAmount === null ? "no fee linked" : `fee ${formatCurrency(t.feeAmount)}`;
  return `${formatCurrency(t.transferredAmount)} from ${t.sourceAccountName ?? "External"}, ${fee}`;
}

/**
 * "incl. $3,400.00 paid first, $400.00 of it at 24.99% APR": what is paid ahead
 * of a transfer, and how much of that is non-promo debt, charged the card's own
 * APR from the start. An earlier transfer moves to that APR only once its promo
 * ends, so it isn't in the second figure.
 */
function paidFirstLine({
  aheadOfIt,
  otherDebt,
}: Pick<BalanceTransferTrackerRow, "aheadOfIt" | "otherDebt">): string {
  const line = `incl. ${formatCurrency(aheadOfIt)} paid first`;
  if (otherDebt === null) return line;
  // Both are whole cents over 100, so equal amounts compare equal.
  const part = otherDebt.owed < aheadOfIt ? `${formatCurrency(otherDebt.owed)} of it ` : "";
  return `${line}, ${part}at ${formatApr(otherDebt.apr)} APR`;
}

/** The status as words. The icon beside it repeats the meaning and is hidden. */
export function statusText(status: TrackerStatus): string {
  switch (status.kind) {
    case "paid_off":
      return "Paid off";
    case "on_track":
      return "On track";
    case "behind":
      return `Behind — ${formatCurrency(status.shortPerMonth)}/mo short`;
    case "expiring":
      return `Expires in ${plural(status.daysLeft, "day")}`;
    case "too_new":
      return "Too new to project";
  }
}

const STATUS_ICON = {
  paid_off: BadgeCheck,
  on_track: CircleCheck,
  behind: TriangleAlert,
  expiring: Clock,
  too_new: Hourglass,
} as const;

/**
 * The Liabilities drilldown's Balance transfers card (Issues #417 and #427):
 * one row per transfer active on the range's end date, tracking whether what
 * is left on it will be cleared before its promo ends. A card's transfers are
 * adjacent rows, soonest-ending first. A paid-off transfer keeps its row until
 * its promo ends, with "—" for everything it has nothing left to measure.
 *
 * When the card's APR is known (Issue #599), Needed / mo names the one its
 * non-promo debt is charged, if it has any. Recorded interest that is added to
 * the pace is shown under it, so on a Behind row, Needed less the 3-month pace
 * less that interest is the shortfall, to within a cent of rounding.
 *
 * A card containing a table rather than KPI figures: the text-5xl row above
 * already clips six-figure values (#356). Status is text with an icon beside
 * it, not colour (#144), and stays in the foreground colour rather than the
 * gain/loss greens and reds that fail contrast in light mode (#406).
 */
export function BalanceTransferTracker({ rows }: BalanceTransferTrackerProps) {
  const asOf = rows[0]?.asOf;
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-sm font-medium">Balance Transfers</CardTitle>
        {asOf && (
          <CardDescription>
            Promos active on {formatLongDate(asOf)}. What&apos;s owed on each
            transfer is estimated from the card&apos;s balance history:
            payments clear the card&apos;s other debt first, then the promo
            that ends soonest. Needed / mo includes what&apos;s paid ahead of a
            transfer, so a card with several needs the largest of its rows.
            Pace is the card&apos;s net paydown per month, leaving out each
            transfer&apos;s own posting and fee.
          </CardDescription>
        )}
      </CardHeader>
      <CardContent>
        {/* w-0 + min-w-full: the table fills the card but adds nothing to the
            page's min-content width. Without it, its no-wrap cells widened the
            whole page at 1280px instead of scrolling inside the card. */}
        <div className="w-0 min-w-full">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Transfer</TableHead>
                <TableHead>Promo</TableHead>
                <TableHead className="text-right">Owed</TableHead>
                <TableHead className="text-right">Needed / mo</TableHead>
                <TableHead className="text-right">Pace / mo</TableHead>
                <TableHead className="text-right">Left at expiry</TableHead>
                <TableHead>Status</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row) => {
                const Icon = STATUS_ICON[row.status.kind];
                const id = row.transfer.balanceTransferId;
                return (
                  <TableRow
                    key={id}
                    data-testid={`balance-transfer-row-${id}`}
                    className="align-top"
                  >
                    <TableCell className="min-w-48 whitespace-normal">
                      <div className="font-medium">{row.accountName}</div>
                      <div className="text-xs text-muted-foreground">
                        {transferLine(row.transfer)}
                      </div>
                    </TableCell>
                    <TableCell className="min-w-40 whitespace-normal">
                      <div>
                        {formatApr(row.transfer.promoApr)} until{" "}
                        {formatLongDate(row.transfer.promoEndDate)}
                      </div>
                      <div className="text-xs text-muted-foreground">
                        {plural(row.monthsRemaining, "month")} left
                        {row.monthlyInterest !== null &&
                          `, ${formatCurrency(row.monthlyInterest)}/mo interest`}
                      </div>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {formatCurrency(row.owed)}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      <div>{money(row.requiredPerMonth)}</div>
                      {/* Why Needed can exceed Owed ÷ months: payments reach
                          this transfer only after what is ahead of it. It
                          wraps rather than widening the column, which would
                          push the table past the card at 1280px. */}
                      {row.requiredPerMonth !== null && row.aheadOfIt > 0 && (
                        <div className="whitespace-normal text-xs text-muted-foreground">
                          {paidFirstLine(row)}
                        </div>
                      )}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      <div>
                        <span className="text-xs text-muted-foreground">3 mo </span>
                        {money(row.threeMonthPace)}
                      </div>
                      {row.interestPaid !== null && (
                        <div className="whitespace-normal text-xs text-muted-foreground">
                          + {formatCurrency(row.interestPaid)} interest paid
                        </div>
                      )}
                      <div>
                        <span className="text-xs text-muted-foreground">range </span>
                        {money(row.rangePace)}
                      </div>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {money(row.projectedAtExpiry)}
                    </TableCell>
                    <TableCell>
                      <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
                        <Icon className="size-4 shrink-0" aria-hidden />
                        {statusText(row.status)}
                      </span>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      </CardContent>
    </Card>
  );
}
