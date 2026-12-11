"use client";

import { useCallback, useRef, useState } from "react";
import { CircleAlert } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { BudgetTotalDialog } from "@/components/accounting/budget-total-dialog";
import { StopBudgetTotalDialog } from "@/components/accounting/stop-budget-total-dialog";
import { monthHasTurned } from "@/components/accounting/budget-view";
import { formatCurrency } from "@/lib/format/financial";
import { formatMonthYear } from "@/lib/format/dates";
import type { ActionState } from "@/lib/actions/utils";
import type { BudgetMonth, BudgetTotal } from "@/lib/queries/budgets";

type Action = (prevState: ActionState, formData: FormData) => Promise<ActionState>;

interface BudgetTotalCardProps {
  /** The total in force in the page's month, and what's allocated (`getBudgetTotal(month)`). */
  total: BudgetTotal;
  /** The month a change applies to, and the instant it ends (`getBudgetMonth()`). */
  month: BudgetMonth;
  createAction: Action;
  updateAction: Action;
  stopAction: Action;
}

/**
 * The Current monthly total card (Issue #554): the amount there is to budget each
 * month, what the category budgets take of it, and what's left, with set, edit
 * and stop in dialogs. The actions are props, injected by the page.
 */
export function BudgetTotalCard({ total, month, createAction, updateAction, stopAction }: BudgetTotalCardProps) {
  const { total: amount, allocated, available, since } = total;
  // One condition, so TypeScript narrows all three wherever it holds.
  const inForce = amount !== null && available !== null && since !== null;

  // Set total and Edit total are one button, so a set, an edit or a stop that
  // changes its label leaves focus on it rather than dropping it to <body>.
  const primaryRef = useRef<HTMLButtonElement>(null);
  // A refusal revalidates the page, and one that finds no total (stopped in
  // another tab) removes Stop total while its dialog stays open: a close then
  // sends focus to the first button rather than dropping it to <body>.
  const stopRef = useRef<HTMLButtonElement>(null);
  const focusOnClose = useCallback(() => (stopRef.current?.isConnected ? true : primaryRef.current), []);
  // What the save dialog edits, read when it opens: the total in force, or
  // `null` to set one, and the month it applies from. A revalidation while it's
  // open, such as the one after a refusal, changes neither: not its action, and
  // not the month it shows and posts, which a refusal for a month that has
  // ended would otherwise move on to the next.
  const [saveTarget, setSaveTarget] = useState<{ total: number | null; month: BudgetMonth } | null>(null);
  // The month the stop dialog opened with, while it's open, for the same reason.
  const [stopMonth, setStopMonth] = useState<BudgetMonth | null>(null);
  // Read when a dialog opens, not at render, so a tab left open past the
  // database's month end says so rather than offering a save it would refuse.
  const [monthTurned, setMonthTurned] = useState(false);
  const refreshMonth = () => setMonthTurned(monthHasTurned(month.endsAt));
  const openSave = () => {
    refreshMonth();
    setSaveTarget({ total: amount, month });
  };
  const openStop = () => {
    refreshMonth();
    setStopMonth(month);
  };
  // Stable, because the dialogs' toast effects depend on them: a new function
  // on each render would toast the same result again.
  const closeSave = useCallback((open: boolean) => {
    if (!open) setSaveTarget(null);
  }, []);
  const closeStop = useCallback((open: boolean) => {
    if (!open) setStopMonth(null);
  }, []);

  return (
    <>
      <Card>
        <CardHeader>
          {/* "Current", as Current budgets is: the spending card above can show
              an earlier month, and this card is always today's total (#544). */}
          <CardTitle>Current monthly total</CardTitle>
          <CardDescription>
            The amount you have to budget each month. Category budgets must fit
            inside it, and a yearly budget counts as a twelfth of its cap.
          </CardDescription>
          {/* Stacked on a phone, so two buttons don't squeeze the description
              into a narrow column beside them. */}
          <CardAction className="flex flex-col items-end gap-1 sm:flex-row sm:items-center sm:gap-2">
            {/* Always first and always mounted: only its label changes. */}
            <Button ref={primaryRef} variant="outline" size="sm" onClick={openSave}>
              {inForce ? "Edit total" : "Set total"}
            </Button>
            {inForce && (
              <Button ref={stopRef} variant="outline" size="sm" onClick={openStop}>
                Stop total
              </Button>
            )}
          </CardAction>
        </CardHeader>
        <CardContent>
          {inForce ? (
            <div className="space-y-3">
              <dl className="grid gap-4 sm:grid-cols-3">
                <div className="space-y-1">
                  <dt className="text-sm text-muted-foreground">Total</dt>
                  <dd className="text-lg font-semibold tabular-nums">{formatCurrency(amount)}</dd>
                </div>
                <div className="space-y-1">
                  <dt className="text-sm text-muted-foreground">Allocated</dt>
                  <dd className="text-lg font-semibold tabular-nums">{formatCurrency(allocated)}</dd>
                </div>
                <div className="space-y-1">
                  <dt className="text-sm text-muted-foreground">Available</dt>
                  <dd className="text-lg font-semibold tabular-nums">
                    {available < 0 ? (
                      // In words, not by colour alone, as the gauges show an
                      // over-budget cap (Issue #543).
                      <span className="flex items-center gap-1 text-destructive">
                        <CircleAlert className="size-4" aria-hidden="true" />
                        <span>{`Over by ${formatCurrency(-available)}`}</span>
                      </span>
                    ) : (
                      formatCurrency(available)
                    )}
                  </dd>
                </div>
              </dl>
              <p className="text-sm text-muted-foreground">Since {formatMonthYear(since)}</p>
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">
              No monthly total is set, so category budgets can be any amount.
              {allocated > 0 && ` They add up to ${formatCurrency(allocated)} a month.`}
            </p>
          )}
        </CardContent>
      </Card>

      {/* Mounted only while open, so each dialog starts from fresh state. */}
      {saveTarget && (
        <BudgetTotalDialog
          open
          onOpenChange={closeSave}
          action={saveTarget.total === null ? createAction : updateAction}
          month={saveTarget.month}
          monthTurned={monthTurned}
          allocated={allocated}
          total={saveTarget.total ?? undefined}
        />
      )}

      {stopMonth && (
        <StopBudgetTotalDialog
          open
          onOpenChange={closeStop}
          action={stopAction}
          month={stopMonth}
          monthTurned={monthTurned}
          focusAfterStop={primaryRef}
          focusOnClose={focusOnClose}
        />
      )}
    </>
  );
}
