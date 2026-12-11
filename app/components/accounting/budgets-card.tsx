"use client";

import { useCallback, useMemo, useRef, useState } from "react";
import { CircleStop, Pencil } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  Card,
  CardAction,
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
import type { LookupOption } from "@/components/transactions/combobox-fields";
import { BudgetDialog } from "@/components/accounting/budget-dialog";
import { StopBudgetDialog } from "@/components/accounting/stop-budget-dialog";
import { PERIOD_LABELS, monthHasTurned } from "@/components/accounting/budget-view";
import { formatCurrency } from "@/lib/format/financial";
import { formatMonthYear } from "@/lib/format/dates";
import type { ActionState } from "@/lib/actions/utils";
import type { Budget, BudgetMonth, BudgetTotal } from "@/lib/queries/budgets";

type Action = (prevState: ActionState, formData: FormData) => Promise<ActionState>;

interface BudgetsCardProps {
  /** The budgets in force in the page's month, by category name (`getBudgets(month)`). */
  budgets: Budget[];
  /** Every transaction category. */
  categories: LookupOption[];
  /** The month a change applies to, and the instant it ends (`getBudgetMonth()`). */
  month: BudgetMonth;
  /**
   * Whether any budget has ever been set (`getEarliestBudgetMonth()` isn't
   * `null`), so an empty list can say every budget was stopped (Issue #544).
   */
  hasHistory: boolean;
  /**
   * The monthly total in force (`getBudgetTotal(month)`). While there is one, a
   * yearly row shows its monthly share, the figure Allocated counts (Issue
   * #554). Allocated is a separate read, so a save landing between the two
   * can leave them a change apart until the next render.
   */
  total: BudgetTotal;
  createAction: Action;
  updateAction: Action;
  stopAction: Action;
}

const ALL_BUDGETED_ID = "budgets-all-budgeted";

/**
 * The Budget tab (Issue #542): every budget in force, with add, edit and stop
 * in dialogs, as the Recurring tab manages its rows. The actions are props,
 * injected by the page.
 */
export function BudgetsCard({
  budgets,
  categories,
  month,
  hasHistory,
  total,
  createAction,
  updateAction,
  stopAction,
}: BudgetsCardProps) {
  const showShares = total.total !== null;
  // A category has at most one budget in force, so an add offers the rest.
  const unbudgeted = useMemo(() => {
    const budgeted = new Set(budgets.map((b) => b.transactionCategoryId));
    return categories.filter((c) => !budgeted.has(c.id));
  }, [budgets, categories]);
  const allBudgeted = unbudgeted.length === 0;

  const addButtonRef = useRef<HTMLButtonElement>(null);
  const [addOpen, setAddOpen] = useState(false);
  const [editTarget, setEditTarget] = useState<Budget | null>(null);
  const [stopTarget, setStopTarget] = useState<Budget | null>(null);
  // Read when a dialog opens, not at render, so a tab left open past the
  // database's month end says so rather than offering a save it would refuse.
  const [monthTurned, setMonthTurned] = useState(false);
  const refreshMonth = () => setMonthTurned(monthHasTurned(month.endsAt));
  const openAdd = () => {
    // aria-disabled rather than disabled, so the button stays in the Tab
    // order and its reason is read; a click then does nothing.
    if (allBudgeted) return;
    refreshMonth();
    setAddOpen(true);
  };
  const openEdit = (b: Budget) => {
    refreshMonth();
    setEditTarget(b);
  };
  const openStop = (b: Budget) => {
    refreshMonth();
    setStopTarget(b);
  };
  // Stable, because the dialogs' toast effects depend on them: a new function
  // on each render would toast the same result again.
  const closeEdit = useCallback((open: boolean) => {
    if (!open) setEditTarget(null);
  }, []);
  const closeStop = useCallback((open: boolean) => {
    if (!open) setStopTarget(null);
  }, []);

  return (
    <>
      <Card>
        <CardHeader>
          <CardTitle>Current budgets</CardTitle>
          <CardDescription>
            A spending cap for a category, per month or per year. Each carries
            forward until you change it, and a change applies from this month
            on: earlier months keep the cap they had.
          </CardDescription>
          <CardAction className="flex flex-col items-end gap-1">
            <Button
              ref={addButtonRef}
              variant="outline"
              size="sm"
              onClick={openAdd}
              aria-disabled={allBudgeted || undefined}
              className="aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
              aria-describedby={allBudgeted ? ALL_BUDGETED_ID : undefined}
            >
              Add budget
            </Button>
            {allBudgeted && (
              <p id={ALL_BUDGETED_ID} className="text-xs text-muted-foreground">
                Every category has a budget.
              </p>
            )}
          </CardAction>
        </CardHeader>
        <CardContent>
          {budgets.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              {/* The control is named as a screen reader announces it, since
                  the glyph alone reads as a quotation mark. */}
              {hasHistory
                ? "No budgets are in force. Earlier months keep the budgets they had: use Previous month (‹) on the spending card to look back, or Add budget to set a new one."
                : "No budgets yet. Use Add budget to set a monthly or yearly cap for a category."}
            </p>
          ) : (
            // w-0 + min-w-full: the table fills the card without adding to the
            // page's min-content width (the #417 fix for no-wrap cells
            // widening the whole page).
            <div className="w-0 min-w-full">
              <Table aria-label="Budgets">
                <TableHeader>
                  <TableRow>
                    <TableHead>Category</TableHead>
                    <TableHead>Period</TableHead>
                    <TableHead className="text-right">Cap</TableHead>
                    <TableHead>Since</TableHead>
                    <TableHead className="w-16">
                      <span className="sr-only">Actions</span>
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {budgets.map((b) => (
                    <TableRow key={b.transactionCategoryId} data-testid={`budget-${b.transactionCategoryId}`}>
                      <TableCell className="min-w-40 whitespace-normal font-medium">{b.category}</TableCell>
                      <TableCell>{PERIOD_LABELS[b.period]}</TableCell>
                      <TableCell className="text-right tabular-nums">
                        {formatCurrency(b.amount)}
                        {showShares && b.period === "year" && (
                          <span className="block text-xs text-muted-foreground">
                            {formatCurrency(b.monthlyShare)} a month
                          </span>
                        )}
                      </TableCell>
                      <TableCell>{formatMonthYear(b.since)}</TableCell>
                      <TableCell>
                        <div className="flex items-center justify-end gap-1">
                          <Button
                            variant="ghost"
                            size="icon-xs"
                            aria-label={`Edit budget ${b.category}`}
                            onClick={() => openEdit(b)}
                          >
                            <Pencil className="size-3.5" />
                          </Button>
                          <Button
                            variant="ghost"
                            size="icon-xs"
                            aria-label={`Stop budget ${b.category}`}
                            onClick={() => openStop(b)}
                          >
                            <CircleStop className="size-3.5" />
                          </Button>
                        </div>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Mounted only while open, so each dialog starts from fresh state. */}
      {addOpen && (
        <BudgetDialog
          key="add"
          open={addOpen}
          onOpenChange={setAddOpen}
          action={createAction}
          categories={unbudgeted}
          month={month}
          monthTurned={monthTurned}
        />
      )}

      {editTarget && (
        <BudgetDialog
          key={`edit-${editTarget.transactionCategoryId}`}
          open={!!editTarget}
          onOpenChange={closeEdit}
          action={updateAction}
          budget={editTarget}
          month={month}
          monthTurned={monthTurned}
        />
      )}

      {stopTarget && (
        <StopBudgetDialog
          key={`stop-${stopTarget.transactionCategoryId}`}
          open={!!stopTarget}
          onOpenChange={closeStop}
          action={stopAction}
          budget={stopTarget}
          month={month}
          monthTurned={monthTurned}
          focusAfterStop={addButtonRef}
        />
      )}
    </>
  );
}
