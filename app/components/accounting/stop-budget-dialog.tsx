"use client";

import { useActionState, useEffect, type RefObject } from "react";
import { useFormStatus } from "react-dom";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { ActionState } from "@/lib/actions/utils";
import type { Budget, BudgetMonth } from "@/lib/queries/budgets";
import { MONTH_CHANGED_MESSAGE } from "@/lib/validations/budget";

const initialState: ActionState = { success: false, errors: {}, message: "" };

interface StopBudgetDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  action: (prevState: ActionState, formData: FormData) => Promise<ActionState>;
  budget: Budget;
  /** The month the page read: the one the stop applies from. */
  month: BudgetMonth;
  /** The month ended before the dialog opened, so the stop would be refused. */
  monthTurned: boolean;
  /**
   * Where focus goes once the stop succeeds: the row, and the Stop button a
   * close would return it to, go from the list.
   */
  focusAfterStop: RefObject<HTMLElement | null>;
  /**
   * Where focus goes when the dialog closes, other than after a stop: back to
   * the control that opened it unless this says otherwise (Base UI's
   * `finalFocus`). The card sends it to Add budget once that control is gone.
   */
  focusOnClose?: () => boolean | HTMLElement | null;
}

function StopButton({ disabled }: { disabled: boolean }) {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" variant="destructive" disabled={disabled || pending}>
      {pending ? "Stopping..." : "Stop budget"}
    </Button>
  );
}

/**
 * Confirms stopping a budget (Issue #542). Built like DeleteEntityDialog,
 * whose "cannot be undone" doesn't fit: a stop applies from this month on,
 * earlier months keep their cap, and a budget can be added again.
 */
export function StopBudgetDialog({
  open,
  onOpenChange,
  action,
  budget,
  month,
  monthTurned,
  focusAfterStop,
  focusOnClose,
}: StopBudgetDialogProps) {
  const [state, formAction] = useActionState(action, initialState);

  useEffect(() => {
    if (!state.message) return;
    if (state.success) {
      toast.success(state.message);
      onOpenChange(false);
    } else {
      toast.error(state.message);
    }
  }, [state, onOpenChange]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent finalFocus={state.success ? focusAfterStop : (focusOnClose ?? true)}>
        <DialogHeader>
          <DialogTitle>Stop this budget?</DialogTitle>
          {monthTurned ? (
            <DialogDescription role="status">{MONTH_CHANGED_MESSAGE}</DialogDescription>
          ) : (
            <DialogDescription>
              <strong>{budget.category}</strong> has no budget from {month.label} on.
              Earlier months keep the cap they had.
            </DialogDescription>
          )}
        </DialogHeader>
        {/* A refusal stays in the dialog as well as the toast. */}
        {!state.success && state.message && (
          <p role="alert" className="text-sm text-destructive">
            {state.message}
          </p>
        )}
        <DialogFooter>
          <DialogClose render={<Button variant="outline" />}>Cancel</DialogClose>
          <form action={formAction}>
            <input type="hidden" name="transactionCategoryId" value={budget.transactionCategoryId} />
            <input type="hidden" name="loadedMonth" value={month.month} />
            <StopButton disabled={monthTurned} />
          </form>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
