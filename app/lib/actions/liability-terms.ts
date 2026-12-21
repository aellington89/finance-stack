"use server";

import { revalidatePath } from "next/cache";
import { eq, sql } from "drizzle-orm";
import { auditedTransaction, type Tx } from "@/lib/db/audited";
import { accountTerms } from "@/drizzle/schema";
import { liabilityTermsFormSchema } from "@/lib/validations/liability-terms";
import { parseEntityId } from "@/lib/validations/id";
import { isLiabilityCategory } from "@/lib/queries/liability-categories";
import { type ActionState, buildFieldErrors } from "@/lib/actions/utils";
import { actionFailure } from "@/lib/actions/failure";
import { requireActionUser } from "@/lib/auth/guard";

// A liability account's terms (Issue #597, ADR 0011): each change to its APR
// and credit limit, with the date it took effect, in account_terms. Every read
// goes through termsInForceOn() in lib/queries/liability-terms.ts.
//
// A save runs in one transaction:
//   1. Lock the account FOR NO KEY UPDATE. An account delete waits for the
//      save or is waited on, so a save never reads an account that a delete
//      then removes under it. Not FOR UPDATE: that would also hold up every
//      transactions write on the account, which takes FOR KEY SHARE for its
//      foreign key (Issue #542).
//   2. Then lock its type FOR SHARE, so a change to the type's category waits
//      for the save, and read whether it's a liability. #607 adds the guards
//      on that path, and the race test for this lock with them.
//   3. Check the date, in SQL: from the account's opened_date (when set)
//      through its closed_date or CURRENT_DATE, whichever is earlier, and not
//      a date the account already has a change on. Two saves of one date take
//      turns on the account lock, so the second is refused here, and the
//      UNIQUE stays the backstop.
//   4. Insert the change.
//
// Everything the save checks is read after both locks. A delete removes one
// change. #597's Part 4 adds editing a loaded change, refusing an empty first
// one, and the delete's own lock on the account.
//
// Module-private helpers only: a "use server" module may export nothing but
// async actions, and validation-contract.test.ts holds each export to a
// registry row.

const DELETED: ActionState = { success: false, errors: {}, message: "This account was deleted. Reload the page." };

const NOT_A_LIABILITY: ActionState = {
  success: false,
  errors: {},
  message: "Only liability accounts have rates and limits.",
};

/** Steps 1 and 2: the refusal to hand back, or `null` once both locks are held. */
async function lockLiabilityAccount(tx: Tx, accountId: number): Promise<ActionState | null> {
  const account = await tx.execute<{ account_type_id: number }>(sql`
    SELECT account_type_id FROM accounts
    WHERE account_id = ${accountId}
    FOR NO KEY UPDATE
  `);
  if (account.rows.length === 0) return DELETED;

  const type = await tx.execute<{ account_type_category_id: number }>(sql`
    SELECT account_type_category_id FROM account_types
    WHERE account_type_id = ${account.rows[0].account_type_id}
    FOR SHARE
  `);
  if (!isLiabilityCategory(type.rows[0].account_type_category_id)) return NOT_A_LIABILITY;
  return null;
}

/** A refusal of the date: a field error on Effective from, and the message. */
function dateRefusal(message: string): ActionState {
  return { success: false, errors: buildFieldErrors([{ path: ["effectiveOn"], message }]), message };
}

/** Step 3, under both locks: the refusal to hand back, or `null` when the date fits. */
async function checkDate(tx: Tx, accountId: number, effectiveOn: string): Promise<ActionState | null> {
  // LEAST skips a NULL closed_date. A NULL opened_date leaves empty and the
  // lower bound NULL, so false.
  const result = await tx.execute<{
    opened: string | null;
    window_end: string;
    empty: boolean;
    outside: boolean;
    taken: boolean;
  }>(sql`
    SELECT to_char(w.opened_date, 'YYYY-MM-DD') AS opened,
           to_char(w.window_end, 'YYYY-MM-DD') AS window_end,
           COALESCE(w.opened_date > w.window_end, false) AS empty,
           (${effectiveOn}::date > w.window_end OR COALESCE(${effectiveOn}::date < w.opened_date, false)) AS outside,
           EXISTS (
             SELECT 1 FROM account_terms
             WHERE account_id = ${accountId} AND effective_on = ${effectiveOn}::date
           ) AS taken
    FROM (
      SELECT opened_date, LEAST(closed_date, CURRENT_DATE) AS window_end
      FROM accounts
      WHERE account_id = ${accountId}
    ) w
  `);
  const { opened, window_end, empty, outside, taken } = result.rows[0];

  if (empty) {
    return dateRefusal(`No date fits: this account's opened date, ${opened}, is after its closed date or today.`);
  }
  if (outside) {
    return dateRefusal(
      opened === null
        ? `Effective from can't be after ${window_end}.`
        : `Effective from must be from ${opened} through ${window_end}.`
    );
  }
  if (taken) {
    return { success: false, errors: {}, message: `There's already a change on ${effectiveOn}. Edit that one instead.` };
  }
  return null;
}

export async function saveLiabilityTerms(prevState: ActionState, formData: FormData): Promise<ActionState> {
  const denied = await requireActionUser();
  if (denied) return denied;

  const accountId = parseEntityId(formData.get("accountId"));
  if (accountId === null) {
    return { success: false, errors: {}, message: "Invalid account ID" };
  }

  const result = liabilityTermsFormSchema.safeParse({
    effectiveOn: formData.get("effectiveOn") ?? undefined,
    apr: formData.get("apr") ?? undefined,
    creditLimit: formData.get("creditLimit") ?? undefined,
  });
  if (!result.success) {
    return { success: false, errors: buildFieldErrors(result.error.issues), message: "Validation failed" };
  }
  const { effectiveOn, apr, creditLimit } = result.data;

  let refused: ActionState | null = null;
  try {
    await auditedTransaction(async (tx) => {
      refused = (await lockLiabilityAccount(tx, accountId)) ?? (await checkDate(tx, accountId, effectiveOn));
      if (refused) return;
      await tx.insert(accountTerms).values({ accountId, effectiveOn, apr, creditLimit });
    });
  } catch (error) {
    return actionFailure("saveLiabilityTerms", error, "Failed to save the rate change. Please try again.");
  }

  if (refused) return refused;

  revalidatePath(`/accounts/${accountId}/edit`);
  return { success: true, errors: {}, message: "Rate change saved" };
}

export async function deleteLiabilityTerms(prevState: ActionState, formData: FormData): Promise<ActionState> {
  const denied = await requireActionUser();
  if (denied) return denied;

  const accountTermId = parseEntityId(formData.get("accountTermId"));
  if (accountTermId === null) {
    return { success: false, errors: {}, message: "Invalid rate change ID" };
  }

  let accountId: number | null = null;
  try {
    await auditedTransaction(async (tx) => {
      const [row] = await tx
        .delete(accountTerms)
        .where(eq(accountTerms.accountTermId, accountTermId))
        .returning({ accountId: accountTerms.accountId });
      accountId = row?.accountId ?? null;
    });
  } catch (error) {
    return actionFailure("deleteLiabilityTerms", error, "Failed to delete the rate change. Please try again.");
  }

  if (accountId === null) {
    return { success: false, errors: {}, message: "This change was removed. Reload to see the current history." };
  }

  revalidatePath(`/accounts/${accountId}/edit`);
  return { success: true, errors: {}, message: "Rate change deleted" };
}
