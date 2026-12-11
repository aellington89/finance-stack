"use client";

import { useActionState, useEffect, useState } from "react";
import { useFormStatus } from "react-dom";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { CurrencyInput } from "@/components/ui/currency-input";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { formatCurrency } from "@/lib/format/financial";
import { MONTH_CHANGED_MESSAGE } from "@/lib/validations/budget";
import type { ActionState } from "@/lib/actions/utils";
import type { BudgetMonth } from "@/lib/queries/budgets";

const initialState: ActionState = { success: false, errors: {}, message: "" };

interface BudgetTotalDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  action: (prevState: ActionState, formData: FormData) => Promise<ActionState>;
  /** The month the page read: the one the change applies from. */
  month: BudgetMonth;
  /** The month ended before the dialog opened, so a save would be refused. */
  monthTurned: boolean;
  /** What the category budgets add up to each month, shown under the amount. */
  allocated: number;
  /** Editing: the total in force. Setting: undefined. */
  total?: number;
}

const MONTH_CHANGED_ID = "budget-total-month-changed";
const ALLOCATED_ID = "budget-total-allocated";
const AMOUNT_ERROR_ID = "budget-total-amount-error";

function SubmitButton({ isEdit, monthTurned }: { isEdit: boolean; monthTurned: boolean }) {
  const { pending } = useFormStatus();
  return (
    <Button
      type="submit"
      disabled={monthTurned || pending}
      aria-describedby={monthTurned ? MONTH_CHANGED_ID : undefined}
    >
      {pending ? "Saving..." : isEdit ? "Save Changes" : "Set total"}
    </Button>
  );
}

/**
 * Set or edit the monthly total (Issue #554), as BudgetDialog sets a budget:
 * every change applies from the month the page showed, and once that month has
 * ended the dialog says the page needs a reload instead, and won't save.
 */
export function BudgetTotalDialog({
  open,
  onOpenChange,
  action,
  month,
  monthTurned,
  allocated,
  total,
}: BudgetTotalDialogProps) {
  const isEdit = total !== undefined;
  const title = isEdit ? "Edit monthly total" : "Set monthly total";
  const [state, formAction] = useActionState(action, initialState);
  const [amount, setAmount] = useState(isEdit ? total.toFixed(2) : "");

  // A refusal the amount doesn't show, such as "A monthly total is already
  // set." or a month that has turned, stays in the dialog as well as the toast.
  const amountErrors = state.errors.amount;
  const refusal = !state.success && state.message && !amountErrors?.length ? state.message : null;
  // The hint, then the field's error, so a screen reader reads why it's invalid.
  const describedBy =
    [allocated > 0 ? ALLOCATED_ID : null, amountErrors?.length ? AMOUNT_ERROR_ID : null].filter(Boolean).join(" ") ||
    undefined;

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
      <DialogContent className="max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            The amount you have to budget each month, carried forward until you
            change it. Category budgets must fit inside it.
          </DialogDescription>
        </DialogHeader>
        <form action={formAction} className="space-y-4" aria-label={title}>
          <input type="hidden" name="loadedMonth" value={month.month} />

          <div className="space-y-2">
            <Label htmlFor="budget-total-amount">Amount *</Label>
            <input type="hidden" name="amount" value={amount} />
            <CurrencyInput
              id="budget-total-amount"
              value={amount}
              onChange={setAmount}
              autoComplete="off"
              aria-invalid={amountErrors ? true : undefined}
              aria-describedby={describedBy}
            />
            {allocated > 0 && (
              <p id={ALLOCATED_ID} className="text-sm text-muted-foreground">
                Category budgets add up to {formatCurrency(allocated)} a month.
              </p>
            )}
            {amountErrors?.length ? (
              <p id={AMOUNT_ERROR_ID} className="text-sm text-destructive">
                {amountErrors[0]}
              </p>
            ) : null}
          </div>

          {monthTurned ? (
            <p id={MONTH_CHANGED_ID} role="status" className="text-sm text-destructive">
              {MONTH_CHANGED_MESSAGE}
            </p>
          ) : (
            <p className="text-sm text-muted-foreground">
              Applies from {month.label}. Earlier months keep their total.
            </p>
          )}

          {refusal && (
            <p role="alert" className="text-sm text-destructive">
              {refusal}
            </p>
          )}

          <DialogFooter>
            <DialogClose render={<Button variant="outline" />}>Cancel</DialogClose>
            <SubmitButton isEdit={isEdit} monthTurned={monthTurned} />
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
