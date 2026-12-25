"use client";

import { useActionState, useEffect, useId, useState } from "react";
import { useFormStatus } from "react-dom";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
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
import { changeInForceOn, isCompleteDate } from "@/components/accounts/liability-terms-view";
import { readAmount } from "@/lib/forms/amount";
import type { ActionState } from "@/lib/actions/utils";
import type { LiabilityTermsChange, TermValues } from "@/lib/queries/liability-terms";

const initialState: ActionState = { success: false, errors: {}, message: "" };

/** The fields the form shows an error under. A refusal on none of them shows in an alert. */
const FIELDS = ["effectiveOn", "apr", "creditLimit"];

interface RatesAndLimitsDialogProps {
  open: boolean;
  /** Stable (`useCallback`): the result's effect depends on it, so a new one would toast the result again. */
  onOpenChange: (open: boolean) => void;
  /** `saveLiabilityTerms`. */
  action: (prevState: ActionState, formData: FormData) => Promise<ActionState>;
  accountId: number;
  /** The account's opened date, the earliest a change may take; `null` when it has none. */
  openedDate: string | null;
  /** The last date a change may take (`lastChangeDate()`), read when the dialog opened. */
  lastDate: string;
  /** Every change, newest first (`getLiabilityTerms()`), to prefill a new one from. */
  history: LiabilityTermsChange[];
  /** The change being edited. Absent when adding one. */
  change?: LiabilityTermsChange;
  /**
   * Where focus goes when the dialog closes (Base UI's `finalFocus`): to what
   * had it before, unless this says otherwise.
   */
  focusOnClose?: () => HTMLElement | null;
}

function SubmitButton({ isEdit }: { isEdit: boolean }) {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" disabled={pending}>
      {pending ? "Saving..." : isEdit ? "Save Changes" : "Add"}
    </Button>
  );
}

function FieldError({ id, errors }: { id: string; errors?: string[] }) {
  if (!errors?.length) return null;
  return (
    <p id={id} className="text-sm text-destructive">
      {errors[0]}
    </p>
  );
}

/** A field's error, by its id, while it has one: `aria-describedby` for its input. */
const describedBy = (id: string, errors?: string[]) => (errors?.length ? id : undefined);

/**
 * The limit an Enter posts, before CurrencyInput's blur rewrites it: the same
 * amount the blur would leave. What can't be read is only trimmed, so the
 * action refuses "7500,50", and a stray "$" too, instead of taking "" as not
 * set and clearing the limit. Spaces alone are not set.
 */
const postedLimit = (value: string) => readAmount(value) ?? value.trim();

/** Values as their fields hold them, the limit as CurrencyInput rewrites it on blur. */
const asTyped = (values: TermValues | null) => ({
  apr: values?.apr == null ? "" : String(values.apr),
  creditLimit: values?.creditLimit == null ? "" : values.creditLimit.toFixed(2),
});

/**
 * Add or edit one change to a liability account's terms (Issue #608): the date
 * it took effect, and the APR and credit limit from then on. An empty value
 * means not set from that date.
 *
 * A new change starts from the values in force on its date, and a new date
 * refills each value not typed or cleared: a backdated APR shouldn't carry
 * today's limit back with it. An edit keeps its row's values.
 *
 * Every field is controlled, so a refusal keeps what was typed. The form is
 * `noValidate`: `min` and `max` only bound the picker, and the action decides
 * and says why, which the browser's own message would otherwise hide.
 *
 * Mount it once per opening (render it only while open, or key it): the
 * values, the change it saves, and the last refusal are read when it mounts.
 * Reading the change once also keeps a second save on the change it opened
 * on, even when a refusal's refresh removes that row from the page. Only
 * `history` is read as it changes, by the next refill.
 */
export function RatesAndLimitsDialog({
  open,
  onOpenChange,
  action,
  accountId,
  openedDate,
  lastDate: lastDateProp,
  history,
  change: changeProp,
  focusOnClose,
}: RatesAndLimitsDialogProps) {
  const [change] = useState(changeProp);
  const [lastDate] = useState(lastDateProp);
  const isEdit = change !== undefined;
  const ids = { effectiveOn: useId(), apr: useId(), creditLimit: useId() };
  const errorId = (field: keyof typeof ids) => `${ids[field]}-error`;
  const title = isEdit ? "Edit change" : "Add a change";
  const [state, formAction] = useActionState(action, initialState);

  const [effectiveOn, setEffectiveOn] = useState(change?.effectiveOn ?? lastDate);
  const [initial] = useState(() => asTyped(change ?? changeInForceOn(history, lastDate)));
  // A text input, never type="number": that reads an entry it can't parse as
  // "", which the action takes as not set, so a typo would clear the APR.
  const [apr, setApr] = useState(initial.apr);
  const [creditLimit, setCreditLimit] = useState(initial.creditLimit);

  // Which values were typed or cleared, even back to what was filled in: a
  // new date leaves those alone. Set from onInput, not onChange: React fires no
  // onChange for a paste of the same text, and CurrencyInput's blur calls it
  // when nothing was typed.
  const [typed, setTyped] = useState({ apr: false, creditLimit: false });
  const markTyped = (field: keyof typeof typed) => setTyped((t) => ({ ...t, [field]: true }));

  const changeDate = (date: string) => {
    setEffectiveOn(date);
    if (isEdit || !isCompleteDate(date)) return;
    const next = asTyped(changeInForceOn(history, date));
    if (!typed.apr) setApr(next.apr);
    if (!typed.creditLimit) setCreditLimit(next.creditLimit);
  };

  // A refusal no field shows, such as a date that already has a change, stays
  // in the dialog as well as the toast.
  const refusal =
    !state.success && state.message && !FIELDS.some((f) => state.errors[f]?.length) ? state.message : null;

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
            The APR and credit limit from a date on. They apply until the next change.
          </DialogDescription>
        </DialogHeader>
        <form action={formAction} noValidate className="space-y-4" aria-label={title}>
          <input type="hidden" name="accountId" value={accountId} />
          {/* Only an absent id means a new change: the action refuses an empty one. */}
          {change && <input type="hidden" name="loadedTermId" value={change.accountTermId} />}

          <div className="space-y-2">
            <Label htmlFor={ids.effectiveOn}>Effective from *</Label>
            <Input
              id={ids.effectiveOn}
              name="effectiveOn"
              type="date"
              value={effectiveOn}
              onChange={(e) => changeDate(e.target.value)}
              min={openedDate ?? undefined}
              max={lastDate}
              aria-invalid={state.errors.effectiveOn ? true : undefined}
              aria-describedby={describedBy(errorId("effectiveOn"), state.errors.effectiveOn)}
            />
            <FieldError id={errorId("effectiveOn")} errors={state.errors.effectiveOn} />
          </div>

          {/* Stacked at every width: side by side, a 13-digit limit is cut off in its input. */}
          <div className="space-y-2">
            <Label htmlFor={ids.apr}>APR (%)</Label>
            <Input
              id={ids.apr}
              name="apr"
              inputMode="decimal"
              value={apr}
              onChange={(e) => setApr(e.target.value)}
              onInput={() => markTyped("apr")}
              autoComplete="off"
              aria-invalid={state.errors.apr ? true : undefined}
              aria-describedby={describedBy(errorId("apr"), state.errors.apr)}
            />
            <FieldError id={errorId("apr")} errors={state.errors.apr} />
          </div>

          <div className="space-y-2">
            <Label htmlFor={ids.creditLimit}>Credit limit</Label>
            <input type="hidden" name="creditLimit" value={postedLimit(creditLimit)} />
            {/* No "0.00" placeholder: empty is not set, and a limit of 0 is refused. */}
            <CurrencyInput
              id={ids.creditLimit}
              value={creditLimit}
              onChange={setCreditLimit}
              onInput={() => markTyped("creditLimit")}
              placeholder=""
              autoComplete="off"
              aria-invalid={state.errors.creditLimit ? true : undefined}
              aria-describedby={describedBy(errorId("creditLimit"), state.errors.creditLimit)}
            />
            <FieldError id={errorId("creditLimit")} errors={state.errors.creditLimit} />
          </div>

          {refusal && (
            <p role="alert" className="text-sm text-destructive">
              {refusal}
            </p>
          )}

          <DialogFooter>
            <DialogClose render={<Button variant="outline" />}>Cancel</DialogClose>
            <SubmitButton isEdit={isEdit} />
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
