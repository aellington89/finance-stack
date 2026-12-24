"use client";

import { Fragment, useLayoutEffect, useRef, useState } from "react";
import { BadgePercent } from "lucide-react";
import type { DebtCost } from "@/lib/queries/debt-cost";
import type { LiabilityPerformanceData } from "@/lib/queries/liabilities-drilldown";
import {
  signedCurrency,
  formatPercentChange,
} from "@/lib/format/financial";
import {
  Table,
  TableBody,
  TableCell,
  TableFooter,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { ExpandToggle } from "@/components/dashboard/expand-toggle";
import { SignedChange } from "@/components/dashboard/signed-change";
import { formatApr, formatAprRate, formatCurrency } from "@/lib/format/financial";
import { formatLongDate } from "@/lib/format/dates";
import { Badge } from "@/components/ui/badge";

interface LiabilityPerformanceTableProps {
  data: LiabilityPerformanceData;
  /**
   * Each account's stated and effective APR (Issue #598). An account that isn't
   * here, such as one closed by the range's end, shows neither.
   */
  aprs?: DebtCost["accounts"];
}

/** "21.99% APR · 20.14% effective", or either half alone. `null` with neither. */
function aprLine({ statedApr, effectiveApr }: DebtCost["accounts"][number]): string | null {
  const parts: string[] = [];
  if (statedApr !== null) parts.push(`${formatApr(statedApr)} APR`);
  if (effectiveApr !== null) parts.push(`${formatAprRate(effectiveApr)} effective`);
  return parts.length > 0 ? parts.join(" · ") : null;
}

export function LiabilityPerformanceTable({
  data,
  aprs = [],
}: LiabilityPerformanceTableProps) {
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const rowRefs = useRef<Map<string, HTMLTableRowElement | null>>(new Map());
  const pendingScroll = useRef<{ key: string; top: number } | null>(null);

  const toggle = (key: string) => {
    const row = rowRefs.current.get(key);
    if (row) {
      pendingScroll.current = {
        key,
        top: row.getBoundingClientRect().top,
      };
    }
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  useLayoutEffect(() => {
    const pending = pendingScroll.current;
    if (!pending) return;
    const row = rowRefs.current.get(pending.key);
    if (row) {
      const delta = row.getBoundingClientRect().top - pending.top;
      if (delta !== 0) window.scrollBy(0, delta);
    }
    pendingScroll.current = null;
  }, [expanded]);

  const setRowRef = (key: string) => (el: HTMLTableRowElement | null) => {
    if (el) rowRefs.current.set(key, el);
    else rowRefs.current.delete(key);
  };

  // `% of Total` divides current value by total current value. Both are
  // negative, so the ratio is positive — display as a normal percent.
  const totalIsNonZero = data.totalCurrentValue !== 0;

  const aprLines = new Map(aprs.map((apr) => [apr.accountId, aprLine(apr)]));
  // From the rows, not `aprs`, which can hold an account the table doesn't list.
  const hasAprLine = data.categories.some((cat) =>
    cat.accountTypes.some((type) =>
      type.accounts.some((acc) => aprLines.get(acc.accountId))
    )
  );

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-sm font-medium">
          Liability Performance
        </CardTitle>
      </CardHeader>
      <CardContent>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Name</TableHead>
              <TableHead className="text-right">Balance</TableHead>
              <TableHead className="text-right">Change</TableHead>
              <TableHead className="text-right">% Change</TableHead>
              <TableHead className="text-right">% of Total</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {data.categories.map((cat) => {
              const catKey = `cat:${cat.categoryId}`;
              const catOpen = expanded.has(catKey);
              return (
                <Fragment key={catKey}>
                  <TableRow
                    ref={setRowRef(catKey)}
                    className="cursor-pointer"
                    onClick={() => toggle(catKey)}
                    data-testid={`row-${catKey}`}
                  >
                    <TableCell className="text-muted-foreground">
                      <ExpandToggle
                        expanded={catOpen}
                        onToggle={() => toggle(catKey)}
                      >
                        {cat.categoryName}
                      </ExpandToggle>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {formatCurrency(cat.currentValue)}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      <SignedChange value={cat.change}>
                        {signedCurrency(cat.change)}
                      </SignedChange>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      <SignedChange value={cat.percentChange}>
                        {formatPercentChange(cat.percentChange)}
                      </SignedChange>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {cat.percentOfTotal.toFixed(2)}%
                    </TableCell>
                  </TableRow>
                  {catOpen &&
                    cat.accountTypes.map((type) => {
                      const typeKey = `type:${cat.categoryId}:${type.accountTypeId}`;
                      const typeOpen = expanded.has(typeKey);
                      return (
                        <Fragment key={typeKey}>
                          <TableRow
                            ref={setRowRef(typeKey)}
                            className="cursor-pointer"
                            onClick={() => toggle(typeKey)}
                            data-testid={`row-${typeKey}`}
                          >
                            <TableCell className="text-muted-foreground pl-8">
                              <ExpandToggle
                                expanded={typeOpen}
                                onToggle={() => toggle(typeKey)}
                              >
                                {type.accountTypeName}
                              </ExpandToggle>
                            </TableCell>
                            <TableCell className="text-right tabular-nums">
                              {formatCurrency(type.currentValue)}
                            </TableCell>
                            <TableCell className="text-right tabular-nums">
                              <SignedChange value={type.change}>
                                {signedCurrency(type.change)}
                              </SignedChange>
                            </TableCell>
                            <TableCell className="text-right tabular-nums">
                              <SignedChange value={type.percentChange}>
                                {formatPercentChange(type.percentChange)}
                              </SignedChange>
                            </TableCell>
                            <TableCell className="text-right tabular-nums">
                              {type.percentOfTotal.toFixed(2)}%
                            </TableCell>
                          </TableRow>
                          {typeOpen &&
                            type.accounts.map((acc) => (
                              <TableRow
                                key={`acc:${cat.categoryId}:${type.accountTypeId}:${acc.accountId}`}
                                data-testid={`row-acc:${acc.accountId}`}
                              >
                                <TableCell className="text-muted-foreground pl-14">
                                  {acc.activePromo ? (
                                    <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-1">
                                      <span>{acc.accountName}</span>
                                      {/* Text and an icon, not colour alone
                                          (Issue #144): the badge reads the same
                                          to a screen reader as it looks. */}
                                      <Badge variant="outline">
                                        <BadgePercent aria-hidden />
                                        {formatApr(acc.activePromo.apr)} until{" "}
                                        {formatLongDate(acc.activePromo.endDate)}
                                      </Badge>
                                    </span>
                                  ) : (
                                    acc.accountName
                                  )}
                                  {/* Wraps, though the table's cells don't,
                                      so it can't widen the page. */}
                                  {aprLines.get(acc.accountId) && (
                                    <div className="text-xs whitespace-normal tabular-nums">
                                      {aprLines.get(acc.accountId)}
                                    </div>
                                  )}
                                </TableCell>
                                <TableCell className="text-right tabular-nums">
                                  {formatCurrency(acc.currentValue)}
                                </TableCell>
                                <TableCell className="text-right tabular-nums">
                                  <SignedChange value={acc.change}>
                                    {signedCurrency(acc.change)}
                                  </SignedChange>
                                </TableCell>
                                <TableCell className="text-right tabular-nums">
                                  <SignedChange value={acc.percentChange}>
                                    {formatPercentChange(acc.percentChange)}
                                  </SignedChange>
                                </TableCell>
                                <TableCell className="text-right tabular-nums">
                                  {acc.percentOfTotal.toFixed(2)}%
                                </TableCell>
                              </TableRow>
                            ))}
                        </Fragment>
                      );
                    })}
                </Fragment>
              );
            })}
          </TableBody>
          <TableFooter>
            <TableRow>
              <TableCell className="font-bold">Total</TableCell>
              <TableCell className="text-right font-bold tabular-nums">
                {formatCurrency(data.totalCurrentValue)}
              </TableCell>
              <TableCell className="text-right font-bold tabular-nums">
                <SignedChange value={data.totalChange}>
                  {signedCurrency(data.totalChange)}
                </SignedChange>
              </TableCell>
              <TableCell className="text-right font-bold tabular-nums">
                <SignedChange value={data.totalPercentChange}>
                  {formatPercentChange(data.totalPercentChange)}
                </SignedChange>
              </TableCell>
              <TableCell className="text-right font-bold tabular-nums">
                {totalIsNonZero ? "100.00%" : "0.00%"}
              </TableCell>
            </TableRow>
          </TableFooter>
        </Table>
        {hasAprLine && (
          <p className="mt-4 text-xs text-muted-foreground">
            Expand a category, then an account type, to see each account&apos;s
            APR: the rate you recorded, and the effective rate, which is the
            interest charged in this range as a yearly rate on the average
            balance.
          </p>
        )}
      </CardContent>
    </Card>
  );
}
