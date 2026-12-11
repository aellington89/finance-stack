"use client";

import { useActionState, useEffect, useState } from "react";
import { useFormStatus } from "react-dom";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { CurrencyInput } from "@/components/ui/currency-input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ComboboxField, type LookupOption } from "@/components/transactions/combobox-fields";
import { PERIOD_LABELS } from "@/components/accounting/budget-view";
import { BUDGET_PERIODS, MONTH_CHANGED_MESSAGE, type BudgetPeriod } from "@/lib/validations/budget";
import type { ActionState } from "@/lib/actions/utils";
import type { Budget, BudgetMonth } from "@/lib/queries/budgets";

const initialState: ActionState = { success: false, errors: {}, message: "" };

type BudgetDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  action: (prevState: ActionState, formData: FormData) => Promise<ActionState>;
  /** The month the page read: the one the change applies from. */
  month: BudgetMonth;
  /** The month ended before the dialog opened, so a save would be refused. */
  monthTurned: boolean;
  /**
   * Where focus goes when the dialog closes: back to
   * the control that opened it unless this says otherwise (Base UI's
   * `finalFocus`). The card sends it to Add budget once that control is gone.
   */
  focusOnClose?: () => boolean | HTMLElement | null;
} & (
  | {
      /** Adding: the categories it may pick, those with no budget in force. */
      categories: LookupOption[];
      budget?: undefined;
    }
  | {
      /** Editing: the budget, whose category is shown, not picked. */
      budget: Budget;
      categories?: undefined;
    }
);

const MONTH_CHANGED_ID = "budget-month-changed";

function SubmitButton({ isEdit, monthTurned }: { isEdit: boolean; monthTurned: boolean }) {
  const { pending } = useFormStatus();
  return (
    <Button
      type="submit"
      disabled={monthTurned || pending}
      aria-describedby={monthTurned ? MONTH_CHANGED_ID : undefined}
    >
      {pending ? "Saving..." : isEdit ? "Save Changes" : "Add"}
    </Button>
  );
}

function FieldError({ errors }: { errors?: string[] }) {
  if (!errors?.length) return null;
  return <p className="text-sm text-destructive">{errors[0]}</p>;
}

/**
 * Add or edit one budget (Issue #542): a category's cap, per month or per
 * year. Every change applies from the month the page showed, and the line
 * above the buttons says so; once that month has ended it says the page needs
 * a reload instead, and the dialog won't save.
 */
export function BudgetDialog({
  open,
  onOpenChange,
  action,
  categories,
  budget,
  month,
  monthTurned,
  focusOnClose,
}: BudgetDialogProps) {
  const isEdit = budget !== undefined;
  const title = isEdit ? "Edit budget" : "Add budget";
  const [state, formAction] = useActionState(action, initialState);

  const [transactionCategoryId, setTransactionCategoryId] = useState(
    budget ? String(budget.transactionCategoryId) : ""
  );
  const [period, setPeriod] = useState<BudgetPeriod>(budget?.period ?? "month");
  const [amount, setAmount] = useState(budget ? budget.amount.toFixed(2) : "");

  // A refusal no field shows, such as "This category already has a budget."
  // or a month that has turned, stays in the dialog as well as the toast.
  const shownFields = isEdit ? ["period", "amount"] : ["transactionCategoryId", "period", "amount"];
  const refusal =
    !state.success && state.message && !shownFields.some((f) => state.errors[f]?.length) ? state.message : null;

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
      <DialogContent className="max-h-[90dvh] overflow-y-auto" finalFocus={focusOnClose ?? true}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            A spending cap for one category, carried forward each month or
            year until you change it.
          </DialogDescription>
        </DialogHeader>
        <form action={formAction} className="space-y-4" aria-label={title}>
          <input type="hidden" name="loadedMonth" value={month.month} />

          {budget ? (
            <div className="space-y-2">
              {/* A budget's identity is its category, so an edit shows it
                  rather than offering it. */}
              <input type="hidden" name="transactionCategoryId" value={transactionCategoryId} />
              <dl className="space-y-2">
                <dt className="text-sm font-medium">Category</dt>
                <dd className="text-sm">{budget.category}</dd>
              </dl>
            </div>
          ) : (
            <ComboboxField
              label="Category"
              name="transactionCategoryId"
              options={categories}
              value={transactionCategoryId}
              onChange={setTransactionCategoryId}
              required
              error={state.errors.transactionCategoryId}
            />
          )}

          <div className="space-y-2">
            <Label htmlFor="budget-period">Period *</Label>
            <input type="hidden" name="period" value={period} />
            <Select
              items={PERIOD_LABELS}
              value={period}
              onValueChange={(val) => val && setPeriod(val as BudgetPeriod)}
            >
              <SelectTrigger id="budget-period" className="w-full" aria-invalid={state.errors.period ? true : undefined}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {BUDGET_PERIODS.map((p) => (
                  <SelectItem key={p} value={p}>
                    {PERIOD_LABELS[p]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <FieldError errors={state.errors.period} />
          </div>

          <div className="space-y-2">
            <Label htmlFor="budget-amount">Amount *</Label>
            <input type="hidden" name="amount" value={amount} />
            <CurrencyInput
              id="budget-amount"
              value={amount}
              onChange={setAmount}
              autoComplete="off"
              aria-invalid={state.errors.amount ? true : undefined}
            />
            <FieldError errors={state.errors.amount} />
          </div>

          {monthTurned ? (
            <p id={MONTH_CHANGED_ID} role="status" className="text-sm text-destructive">
              {MONTH_CHANGED_MESSAGE}
            </p>
          ) : (
            <p className="text-sm text-muted-foreground">
              Applies from {month.label}. Earlier months keep their cap.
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
