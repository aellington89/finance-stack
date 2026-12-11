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
import type { BudgetMonth } from "@/lib/queries/budgets";
import { MONTH_CHANGED_MESSAGE } from "@/lib/validations/budget";

const initialState: ActionState = { success: false, errors: {}, message: "" };

interface StopBudgetTotalDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  action: (prevState: ActionState, formData: FormData) => Promise<ActionState>;
  /** The month the page read: the one the stop applies from. */
  month: BudgetMonth;
  /** The month ended before the dialog opened, so the stop would be refused. */
  monthTurned: boolean;
  /**
   * Where focus goes once the stop succeeds: the card's Stop total button, which
   * a close would return it to, goes once no total is in force.
   */
  focusAfterStop: RefObject<HTMLElement | null>;
  /**
   * Where focus goes when the dialog closes other than after a stop: back to
   * Stop total unless this says otherwise (Base UI's `finalFocus`). The card
   * sends it to its first button once Stop total is gone.
   */
  focusOnClose?: () => boolean | HTMLElement | null;
}

function StopButton({ disabled }: { disabled: boolean }) {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" variant="destructive" disabled={disabled || pending}>
      {pending ? "Stopping..." : "Stop total"}
    </Button>
  );
}

/**
 * Confirms stopping the monthly total (Issue #554), as StopBudgetDialog does a
 * budget: the stop applies from this month on, earlier months keep their total,
 * and a total can be set again.
 */
export function StopBudgetTotalDialog({
  open,
  onOpenChange,
  action,
  month,
  monthTurned,
  focusAfterStop,
  focusOnClose,
}: StopBudgetTotalDialogProps) {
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
          <DialogTitle>Stop the monthly total?</DialogTitle>
          {monthTurned ? (
            <DialogDescription role="status">{MONTH_CHANGED_MESSAGE}</DialogDescription>
          ) : (
            <DialogDescription>
              From {month.label}, category budgets can be any amount. Earlier months keep their total.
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
            <input type="hidden" name="loadedMonth" value={month.month} />
            <StopButton disabled={monthTurned} />
          </form>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
