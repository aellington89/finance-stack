"use client";

// A client module only so it can call buttonVariants(), which lives in the
// "use client" components/ui/button.tsx: it has no state or effects. Its links
// stay <a>s; Button's render prop would give them role="button".
//
// The links pass buttonVariants() through cn(), as Button does: unmerged, its
// base border-transparent outlasts the outline variant's border-border in the
// stylesheet, and the light theme's outline disappears.
//
// scroll={false}: only the search parameter changes, and Next would otherwise
// scroll a narrow page back to its top on each click, away from the controls.

import Link from "next/link";
import { ChevronLeft, ChevronRight } from "lucide-react";

import { Button, buttonVariants } from "@/components/ui/button";
import { shiftMonth } from "@/components/accounting/budget-view";
import { formatMonthYear } from "@/lib/format/dates";
import { cn } from "@/lib/utils";

/** The Budget tab; with no `month`, it shows the current month. */
const BUDGET_PATH = "/dashboard/accounting/budget";

/** The Budget tab on `month`, the bare path for the current one (Issue #544). */
function budgetMonthHref(month: string, current: string): string {
  return month === current ? BUDGET_PATH : `${BUDGET_PATH}?month=${month}`;
}

/** "November 2026" for `2026-11`. */
const monthLabel = (month: string) => formatMonthYear(`${month}-01`);

interface BudgetMonthNavProps {
  /** The month shown, `YYYY-MM`. */
  month: string;
  /** The current month, `YYYY-MM`: › stops here. */
  current: string;
  /** The earliest month with a budget change, `YYYY-MM`: ‹ stops here. */
  earliest: string;
}

/**
 * The spending card's month controls (Issue #544): ‹, the month shown, ›, and
 * This month on an earlier month. Each arrow is named for the month it goes
 * to; at a bound it's a disabled button, in place but out of the Tab order.
 */
export function BudgetMonthNav({ month, current, earliest }: BudgetMonthNavProps) {
  const previous = shiftMonth(month, -1);
  const next = shiftMonth(month, 1);
  const arrow = cn(buttonVariants({ variant: "outline", size: "icon" }));

  return (
    <nav aria-label="Budget month" className="flex flex-wrap items-center gap-2">
      <div className="flex items-center gap-2">
        {month > earliest ? (
          <Link
            href={budgetMonthHref(previous, current)}
            scroll={false}
            aria-label={`Previous month: ${monthLabel(previous)}`}
            className={arrow}
          >
            <ChevronLeft aria-hidden="true" />
          </Link>
        ) : (
          <Button variant="outline" size="icon" disabled aria-label="Previous month">
            <ChevronLeft aria-hidden="true" />
          </Button>
        )}
        <span className="min-w-32 text-center font-medium">{monthLabel(month)}</span>
        {month < current ? (
          <Link
            href={budgetMonthHref(next, current)}
            scroll={false}
            aria-label={`Next month: ${monthLabel(next)}`}
            className={arrow}
          >
            <ChevronRight aria-hidden="true" />
          </Link>
        ) : (
          <Button variant="outline" size="icon" disabled aria-label="Next month">
            <ChevronRight aria-hidden="true" />
          </Button>
        )}
      </div>
      {month < current && <ThisMonthLink />}
    </nav>
  );
}

/** The current month's page, from an earlier month or a month that can't be shown. */
export function ThisMonthLink() {
  return (
    <Link
      href={BUDGET_PATH}
      scroll={false}
      className={cn(buttonVariants({ variant: "outline", size: "sm" }))}
    >
      This month
    </Link>
  );
}
