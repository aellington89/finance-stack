"use server";

import { revalidatePath } from "next/cache";
import { sql } from "drizzle-orm";
import { auditedTransaction, type Tx } from "@/lib/db/audited";
import { accountTerms } from "@/drizzle/schema";
import { liabilityTermsFormSchema } from "@/lib/validations/liability-terms";
import { parseEntityId } from "@/lib/validations/id";
import { LIABILITY_CATEGORY_IDS } from "@/lib/queries/liability-categories";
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
//   3. Insert the change.
//
// Everything the save checks is read after both locks. #597's later parts add
// the dates a change may take and a taken date (Part 3), and editing a loaded
// change and refusing an empty first one (Part 4). Until Part 3, a second
// change on a taken date fails the UNIQUE and gets the generic failure.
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

const isLiabilityCategory = (id: number): boolean => (LIABILITY_CATEGORY_IDS as readonly number[]).includes(id);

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
      refused = await lockLiabilityAccount(tx, accountId);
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
