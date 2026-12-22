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
// of what's in force goes through termsInForceOn() in
// lib/queries/liability-terms.ts; only the history there lists the rows.
//
// A save runs in one transaction:
//   1. Lock the account FOR NO KEY UPDATE. An account delete waits for the
//      save or is waited on, so a save never reads an account that a delete
//      then removes under it. Not FOR UPDATE: that would also hold up every
//      transactions write on the account, which takes FOR KEY SHARE for its
//      foreign key (Issue #542).
//   2. Then lock its type FOR SHARE, so a change to the type's category waits
//      for the save, and read whether it's a liability. updateAccount and
//      updateAccountType refuse to undo that while the account has changes.
//   3. For an edit, read the loaded change, on this account only. One that's
//      gone is refused, and an edit that changes nothing returns here: the
//      audit trigger would log its UPDATE. This comes before the checks below,
//      so a change they'd refuse today can still be saved as it stands.
//   4. Check the date, in SQL: from the account's opened_date (when set)
//      through its closed_date or CURRENT_DATE, whichever is earlier, and not
//      a date the account has another change on. Two saves of one date take
//      turns on the account lock, so the second is refused here, and the
//      UNIQUE stays the backstop.
//   5. Refuse a change with both values empty and no earlier change to clear.
//      A delete or a move may still leave one first: it reads the same as
//      having no terms, and refusing would trap the user.
//   6. Insert the change, or update the loaded one, its date included.
//
// Everything the save checks is read after both locks. A delete takes the same
// account lock, so an edit and a delete of one change run one after the other.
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

const REMOVED: ActionState = {
  success: false,
  errors: {},
  message: "This change was removed. Reload to see the current history.",
};

const EMPTY_FIRST: ActionState = { success: false, errors: {}, message: "Enter an APR or a credit limit." };

interface TermsChange {
  accountId: number;
  /** The change being edited, or `null` for a new one. */
  loadedTermId: number | null;
  effectiveOn: string;
  apr: string | null;
  creditLimit: string | null;
}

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

/** Step 3, under both locks: whether the loaded change is still there, and whether the edit changes it. */
async function readLoaded(tx: Tx, change: TermsChange): Promise<"removed" | "unchanged" | "changed"> {
  const { accountId, loadedTermId, effectiveOn, apr, creditLimit } = change;
  const loaded = await tx.execute<{ unchanged: boolean }>(sql`
    SELECT effective_on = ${effectiveOn}::date
           AND apr IS NOT DISTINCT FROM ${apr}::numeric
           AND credit_limit IS NOT DISTINCT FROM ${creditLimit}::numeric AS unchanged
    FROM account_terms
    WHERE account_term_id = ${loadedTermId} AND account_id = ${accountId}
  `);
  if (loaded.rows.length === 0) return "removed";
  return loaded.rows[0].unchanged ? "unchanged" : "changed";
}

/** A refusal of the date: a field error on Effective from, and the message. */
function dateRefusal(message: string): ActionState {
  return { success: false, errors: buildFieldErrors([{ path: ["effectiveOn"], message }]), message };
}

/** Steps 4 and 5, under both locks: the refusal to hand back, or `null` when the change can be written. */
async function checkChange(tx: Tx, change: TermsChange): Promise<ActionState | null> {
  const { accountId, loadedTermId, effectiveOn, apr, creditLimit } = change;
  // LEAST skips a NULL closed_date. A NULL opened_date leaves empty and the
  // lower bound NULL, so false. The loaded change is neither another change on
  // its date nor one before it; IS DISTINCT FROM NULL is true of every row, so
  // a new change leaves none out.
  const result = await tx.execute<{
    opened: string | null;
    window_end: string;
    empty: boolean;
    outside: boolean;
    taken: boolean;
    first: boolean;
  }>(sql`
    SELECT to_char(w.opened_date, 'YYYY-MM-DD') AS opened,
           to_char(w.window_end, 'YYYY-MM-DD') AS window_end,
           COALESCE(w.opened_date > w.window_end, false) AS empty,
           (${effectiveOn}::date > w.window_end OR COALESCE(${effectiveOn}::date < w.opened_date, false)) AS outside,
           EXISTS (
             SELECT 1 FROM account_terms
             WHERE account_id = ${accountId} AND effective_on = ${effectiveOn}::date
               AND account_term_id IS DISTINCT FROM ${loadedTermId}::int
           ) AS taken,
           NOT EXISTS (
             SELECT 1 FROM account_terms
             WHERE account_id = ${accountId} AND effective_on < ${effectiveOn}::date
               AND account_term_id IS DISTINCT FROM ${loadedTermId}::int
           ) AS first
    FROM (
      SELECT opened_date, LEAST(closed_date, CURRENT_DATE) AS window_end
      FROM accounts
      WHERE account_id = ${accountId}
    ) w
  `);
  const { opened, window_end, empty, outside, taken, first } = result.rows[0];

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
  if (first && apr === null && creditLimit === null) return EMPTY_FIRST;
  return null;
}

/** Steps 1 to 6: the refusal to hand back, or `null` once the change is saved. */
async function saveChange(tx: Tx, change: TermsChange): Promise<ActionState | null> {
  const { accountId, loadedTermId, effectiveOn, apr, creditLimit } = change;

  const locked = await lockLiabilityAccount(tx, accountId);
  if (locked) return locked;

  if (loadedTermId !== null) {
    const loaded = await readLoaded(tx, change);
    if (loaded === "removed") return REMOVED;
    if (loaded === "unchanged") return null;
  }

  const refused = await checkChange(tx, change);
  if (refused) return refused;

  if (loadedTermId === null) {
    await tx.insert(accountTerms).values({ accountId, effectiveOn, apr, creditLimit });
  } else {
    await tx
      .update(accountTerms)
      .set({ effectiveOn, apr, creditLimit })
      .where(eq(accountTerms.accountTermId, loadedTermId));
  }
  return null;
}

/**
 * Saves a new change, or edits the one named by `loadedTermId`. Only an absent
 * `loadedTermId` means a new change: an empty one is refused, so an edit that
 * lost its id can't become an insert.
 */
export async function saveLiabilityTerms(prevState: ActionState, formData: FormData): Promise<ActionState> {
  const denied = await requireActionUser();
  if (denied) return denied;

  const accountId = parseEntityId(formData.get("accountId"));
  if (accountId === null) {
    return { success: false, errors: {}, message: "Invalid account ID" };
  }
  const loadedTermId = formData.has("loadedTermId") ? parseEntityId(formData.get("loadedTermId")) : null;
  if (formData.has("loadedTermId") && loadedTermId === null) {
    return { success: false, errors: {}, message: "Invalid rate change ID" };
  }

  const result = liabilityTermsFormSchema.safeParse({
    effectiveOn: formData.get("effectiveOn") ?? undefined,
    apr: formData.get("apr") ?? undefined,
    creditLimit: formData.get("creditLimit") ?? undefined,
  });
  if (!result.success) {
    return { success: false, errors: buildFieldErrors(result.error.issues), message: "Validation failed" };
  }

  let refused: ActionState | null = null;
  try {
    await auditedTransaction(async (tx) => {
      refused = await saveChange(tx, { accountId, loadedTermId, ...result.data });
    });
  } catch (error) {
    return actionFailure("saveLiabilityTerms", error, "Failed to save the rate change. Please try again.");
  }

  // A refusal revalidates too, since it usually means the page was out of date.
  // Not these two: the page would then be a 404 or have no terms card, and the
  // dialog showing the message would go with it.
  if (refused === DELETED || refused === NOT_A_LIABILITY) return refused;

  revalidatePath(`/accounts/${accountId}/edit`);
  if (refused) return refused;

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
      const [term] = await tx
        .select({ accountId: accountTerms.accountId })
        .from(accountTerms)
        .where(eq(accountTerms.accountTermId, accountTermId));
      if (!term) return;
      // The save's own lock: an edit that waits here reads the change only once
      // it's gone, and is refused, rather than updating nothing.
      await tx.execute(sql`SELECT 1 FROM accounts WHERE account_id = ${term.accountId} FOR NO KEY UPDATE`);
      // RETURNING reads the change again, since another delete may have held the lock.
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
    // Only the row names its account, so this names every account's edit page, by
    // its route file: Next's tag for it includes the (app) group. When the
    // account itself was deleted, that page is now a 404, as a reload would show.
    revalidatePath("/(app)/accounts/[id]/edit", "page");
    return REMOVED;
  }

  revalidatePath(`/accounts/${accountId}/edit`);
  return { success: true, errors: {}, message: "Rate change deleted" };
}
