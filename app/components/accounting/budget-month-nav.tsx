"use client";

// A client module so it can call buttonVariants(), which lives in the
// "use client" components/ui/button.tsx, and keep focus in place across a
// month change (below). Its links stay <a>s; Button's render prop would give
// them role="button".
//
// The links pass buttonVariants() through cn(), as Button does: unmerged, its
// base border-transparent outlasts the outline variant's border-border in the
// stylesheet, and the light theme's outline disappears.
//
// A plain click loads through go(), so the tab's other controls build on it while
// it does (latest-address.tsx).
//
// scroll={false}, in go() and on each link: only the search parameter changes,
// and Next would otherwise scroll a narrow page back to its top on each click,
// away from the controls.

import { useEffect, useRef, type MouseEvent } from "react";
import Link from "next/link";
import { ChevronLeft, ChevronRight } from "lucide-react";

import { budgetHref } from "@/components/accounting/budget-view";
import { useLatestAddress } from "@/components/dashboard/latest-address";
import { Button, buttonVariants } from "@/components/ui/button";
import { formatMonthYear } from "@/lib/format/dates";
import { cn } from "@/lib/utils";
import { shiftMonth } from "@/lib/validations/budget-month";

/** "November 2026" for `2026-11`. */
const monthLabel = (month: string) => formatMonthYear(`${month}-01`);

// FOCUS ACROSS A MONTH CHANGE. This month, and an arrow that lands on a bound,
// aren't rendered on the month they go to (an arrow becomes a disabled
// <button>), so focus would fall to <body>: a screen reader is left on the
// document, and Firefox and Safari restart Tab at the top of the page. A press
// records the control and the month it goes to, and the nav's next render of a
// month takes the record: if it shows that month and the control is gone, it
// moves focus to a control that stays. Module-level, not a ref: the error
// state's This month has no nav, and the nav that shows the current month
// mounts fresh. Taken on every month change, so a press whose navigation never
// landed can't move focus on some later one.
const THIS_MONTH = "current";
let pendingPress: { to: string; control: HTMLElement } | null = null;

/** A plain click or Enter, the kind that navigates in this tab. */
function recordPress(event: MouseEvent<HTMLElement>, to: string) {
  if (event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) {
    pendingPress = { to, control: event.currentTarget };
  }
}

interface BudgetMonthNavProps {
  /** The month shown, `YYYY-MM`. */
  month: string;
  /** The current month, `YYYY-MM`: › stops here. */
  current: string;
  /** The earliest month with a change to a budget or to the total, `YYYY-MM`: ‹ stops here. */
  earliest: string;
}

/**
 * The spending card's month controls (Issue #544): ‹, the month shown, ›, and
 * This month on an earlier month. Each arrow is named for the month it goes
 * to; at a bound it's a disabled button, in place but out of the Tab order.
 * The month is a polite live region, so a press that keeps focus on its arrow
 * still announces where it went. Each link keeps the address's other
 * parameters, the chart's range and category, even ones still loading (Issue
 * #560).
 */
export function BudgetMonthNav({ month, current, earliest }: BudgetMonthNavProps) {
  const previous = shiftMonth(month, -1);
  const next = shiftMonth(month, 1);
  const arrow = cn(buttonVariants({ variant: "outline", size: "icon" }));
  const { latest, go } = useLatestAddress();
  // The current month's address has no `month`.
  const hrefFor = (to: string) => budgetHref(latest, { month: to === current ? null : to });
  const load = (event: { preventDefault: () => void }, to: string) => {
    event.preventDefault();
    go(hrefFor(to), { scroll: false });
  };

  const previousRef = useRef<HTMLAnchorElement>(null);
  const nextRef = useRef<HTMLAnchorElement>(null);
  const labelRef = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    const press = pendingPress;
    pendingPress = null;
    // This month goes to whichever month is current on arrival, so a press
    // just before the month turns still lands.
    if (press === null || (press.to === THIS_MONTH ? month !== current : press.to !== month)) return;
    // A press between the bounds keeps its arrow, and focus with it, wherever
    // the browser left focus (Safari's mouse click doesn't focus a link).
    if (press.control.isConnected) return;
    const active = document.activeElement;
    if (active !== null && active !== document.body) return;
    // On a bound, the arrow that stays; with both disabled, the month.
    (previousRef.current ?? nextRef.current ?? labelRef.current)?.focus();
  }, [month, current]);

  return (
    <nav aria-label="Budget month" className="flex flex-wrap items-center gap-2">
      <div className="flex items-center gap-2">
        {month > earliest ? (
          <Link
            ref={previousRef}
            href={hrefFor(previous)}
            scroll={false}
            onClick={(event) => recordPress(event, previous)}
            onNavigate={(event) => load(event, previous)}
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
        <span
          ref={labelRef}
          tabIndex={-1}
          aria-live="polite"
          // The buttons' focus ring, for the one time it takes focus.
          className="min-w-32 rounded-md text-center font-medium outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          {monthLabel(month)}
        </span>
        {month < current ? (
          <Link
            ref={nextRef}
            href={hrefFor(next)}
            scroll={false}
            onClick={(event) => recordPress(event, next)}
            onNavigate={(event) => load(event, next)}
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
  const { latest, go } = useLatestAddress();
  const href = budgetHref(latest, { month: null });
  return (
    <Link
      href={href}
      scroll={false}
      onClick={(event) => recordPress(event, THIS_MONTH)}
      onNavigate={(event) => {
        event.preventDefault();
        go(href, { scroll: false });
      }}
      className={cn(buttonVariants({ variant: "outline", size: "sm" }))}
    >
      This month
    </Link>
  );
}
