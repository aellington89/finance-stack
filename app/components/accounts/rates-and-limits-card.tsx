"use client";

import { useCallback, useRef, useState } from "react";
import { Pencil, Trash2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { lastChangeDate } from "@/components/accounts/liability-terms-view";
import { RatesAndLimitsDialog } from "@/components/accounts/rates-and-limits-dialog";
import { DeleteEntityDialog } from "@/components/settings/delete-entity-dialog";
import { todayAsOf } from "@/components/transactions/recurring-schedule-view";
import type { ActionState } from "@/lib/actions/utils";
import type { LiabilityTerms, LiabilityTermsChange } from "@/lib/queries/liability-terms";
import { formatApr, formatCurrency } from "@/lib/format/financial";
import { formatLongDate } from "@/lib/format/dates";

type Action = (prevState: ActionState, formData: FormData) => Promise<ActionState>;

interface RatesAndLimitsCardProps {
  accountId: number;
  /** The account's opened and closed dates, which bound a change's date. */
  openedDate: string | null;
  closedDate: string | null;
  /** The day the page read, and the instant it ends (`getRecurringToday()`). */
  today: string;
  todayEndsAt: number;
  /** The terms in force today and every change, newest first (`getLiabilityTerms()`). */
  terms: LiabilityTerms;
  /** `saveLiabilityTerms`. */
  saveAction: Action;
  /** `deleteLiabilityTerms`. */
  deleteAction: Action;
}

/** A value as its format writes it. Zero is a value: a 0% APR is set. */
const shown = (value: number | null, format: (n: number) => string): string =>
  value === null ? "Not set" : format(value);

/** A change as its buttons and the delete's question name it. */
const changeName = (change: LiabilityTermsChange): string => `change from ${formatLongDate(change.effectiveOn)}`;

/**
 * The account edit page's Rates and limits section (Issue #608), for liability
 * accounts only: the APR and credit limit in force today, and the dated
 * changes behind them (ADR 0011), added, edited and deleted in dialogs.
 */
export function RatesAndLimitsCard({
  accountId,
  openedDate,
  closedDate,
  today,
  todayEndsAt,
  terms: { inForce, history },
  saveAction,
  deleteAction,
}: RatesAndLimitsCardProps) {
  const addButtonRef = useRef<HTMLButtonElement>(null);
  // The button that opened a dialog. A refusal's refresh can remove its row
  // while the dialog stays open, and focus then goes to Add a change. The
  // button itself, not Base UI's default of what had focus before: Safari's
  // mouse click doesn't focus a button.
  const openerRef = useRef<HTMLElement | null>(null);
  const focusOnClose = useCallback(
    () => (openerRef.current?.isConnected ? openerRef.current : addButtonRef.current),
    []
  );
  // What the open dialog saves (a new change without `change`) and the last
  // date it takes, both read when it opens: a refusal's refresh can drop the
  // row, and a tab left open past midnight shouldn't start on yesterday.
  const [target, setTarget] = useState<{ change?: LiabilityTermsChange; lastDate: string } | null>(null);
  const openDialog = (opener: HTMLElement, change?: LiabilityTermsChange) => {
    openerRef.current = opener;
    setTarget({ change, lastDate: lastChangeDate(todayAsOf(today, todayEndsAt), closedDate) });
  };
  const [deleteTarget, setDeleteTarget] = useState<LiabilityTermsChange | null>(null);
  // Stable, because each dialog's toast effect depends on it.
  const closeDialog = useCallback((open: boolean) => {
    if (open) return;
    setTarget(null);
    setDeleteTarget(null);
  }, []);

  return (
    <>
      <Card>
        <CardHeader>
          <CardTitle>Rates and limits</CardTitle>
          <CardAction>
            <Button ref={addButtonRef} variant="outline" size="sm" onClick={(e) => openDialog(e.currentTarget)}>
              Add a change
            </Button>
          </CardAction>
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
                  <li key={change.accountTermId} className="flex items-start gap-2 py-2">
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="font-medium">{formatLongDate(change.effectiveOn)}</div>
                      <div className="text-xs text-muted-foreground">
                        APR {shown(change.apr, formatApr)}
                        {" · "}
                        Credit limit {shown(change.creditLimit, formatCurrency)}
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      <Button
                        variant="ghost"
                        size="icon-xs"
                        aria-label={`Edit ${changeName(change)}`}
                        onClick={(e) => openDialog(e.currentTarget, change)}
                      >
                        <Pencil className="size-3.5" />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon-xs"
                        aria-label={`Delete ${changeName(change)}`}
                        onClick={(e) => {
                          openerRef.current = e.currentTarget;
                          setDeleteTarget(change);
                        }}
                      >
                        <Trash2 className="size-3.5" />
                      </Button>
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Mounted only while open, so each opening starts from fresh state. */}
      {target && (
        <RatesAndLimitsDialog
          key={target.change?.accountTermId ?? "add"}
          open
          onOpenChange={closeDialog}
          action={saveAction}
          accountId={accountId}
          openedDate={openedDate}
          lastDate={target.lastDate}
          history={history}
          change={target.change}
          focusOnClose={focusOnClose}
        />
      )}

      {deleteTarget && (
        <DeleteEntityDialog
          key={`delete-${deleteTarget.accountTermId}`}
          open
          onOpenChange={closeDialog}
          action={deleteAction}
          itemId={deleteTarget.accountTermId}
          itemIdFieldName="accountTermId"
          itemName={`the ${changeName(deleteTarget)}`}
          entityLabel="rate change"
          detail="The change before it, if there is one, then applies from that date."
          focusAfterDelete={addButtonRef}
          focusOnClose={focusOnClose}
        />
      )}
    </>
  );
}
