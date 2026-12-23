"use client";

import { useActionState, useEffect, type RefObject } from "react";
import { useFormStatus } from "react-dom";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
  DialogClose,
} from "@/components/ui/dialog";

interface ActionState {
  success: boolean;
  errors: Record<string, string[]>;
  message: string;
}

const initialState: ActionState = { success: false, errors: {}, message: "" };

interface DeleteEntityDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  action: (prevState: ActionState, formData: FormData) => Promise<ActionState>;
  itemId: number;
  itemIdFieldName: string;
  itemName: string;
  entityLabel: string;
  /** An extra sentence after the confirmation, e.g. what the delete leaves alone. */
  detail?: string;
  /**
   * Where focus goes once the delete succeeds, for a caller whose row, and the
   * button that opened this, go with it. Without it, to what had it before.
   */
  focusAfterDelete?: RefObject<HTMLElement | null>;
  /**
   * Where focus goes when the dialog closes other than after a delete (Base
   * UI's `finalFocus`): to what had it before, unless this says otherwise.
   */
  focusOnClose?: () => boolean | HTMLElement | null;
}

function DeleteButton() {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" variant="destructive" disabled={pending}>
      {pending ? "Deleting..." : "Delete"}
    </Button>
  );
}

export function DeleteEntityDialog({
  open,
  onOpenChange,
  action,
  itemId,
  itemIdFieldName,
  itemName,
  entityLabel,
  detail,
  focusAfterDelete,
  focusOnClose,
}: DeleteEntityDialogProps) {
  const [state, formAction] = useActionState(action, initialState);

  useEffect(() => {
    if (state.message) {
      if (state.success) {
        toast.success(state.message);
        onOpenChange(false);
      } else {
        toast.error(state.message);
      }
    }
  }, [state, onOpenChange]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent finalFocus={state.success ? focusAfterDelete : (focusOnClose ?? true)}>
        <DialogHeader>
          <DialogTitle>Delete {entityLabel}</DialogTitle>
          <DialogDescription>
            Are you sure you want to delete <strong>{itemName}</strong>? This
            action cannot be undone.{detail && <> {detail}</>}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <DialogClose render={<Button variant="outline" />}>Cancel</DialogClose>
          <form action={formAction}>
            <input type="hidden" name={itemIdFieldName} value={itemId} />
            <DeleteButton />
          </form>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
