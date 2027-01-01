"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db } from "@/lib/db";
import { auditedTransaction, type Tx } from "@/lib/db/audited";
import { accounts, accountBalanceHistory, recurringTransactions, transactions } from "@/drizzle/schema";
import { accountFormSchema, type AccountFormData } from "@/lib/validations/account";
import { parseEntityId } from "@/lib/validations/id";
import { isLiabilityCategory } from "@/lib/queries/liability-categories";
import { rebuildAccountBalance } from "@/lib/queries/rebuild-balance";
import { eq, or, sql } from "drizzle-orm";
import { type ActionState, buildFieldErrors } from "@/lib/actions/utils";
import { actionFailure } from "@/lib/actions/failure";
import { requireActionUser } from "@/lib/auth/guard";
import {
  OPENING_BALANCE_TYPE,
  OPENING_BALANCE_CATEGORY,
} from "@/lib/constants/reference-ids";

function revalidateAccountPaths() {
  revalidatePath("/accounts");
  revalidatePath("/dashboard");
  revalidatePath("/dashboard/accounts");
}

/**
 * Locks an account type FOR SHARE, so its category can't change before this
 * commits, and says whether that category is a liability, or `null` for a type
 * that's gone. The foreign key's FOR KEY SHARE wouldn't stop a category change.
 */
async function lockTypeIsLiability(tx: Tx, accountTypeId: string): Promise<boolean | null> {
  const type = await tx.execute<{ account_type_category_id: number }>(sql`
    SELECT account_type_category_id FROM account_types
    WHERE account_type_id = ${Number(accountTypeId)}
    FOR SHARE
  `);
  if (type.rows.length === 0) return null;
  return isLiabilityCategory(type.rows[0].account_type_category_id);
}

/**
 * The loan terms to save (Issue #600, ADR 0011): what was posted on a liability,
 * and none on any other type, whatever was posted. `isLiability` comes from the
 * locked type, so a save can't leave terms on a type that stops being one meanwhile.
 */
function loanTermsToSave(data: AccountFormData, isLiability: boolean) {
  return {
    originalPrincipal: (isLiability && data.originalPrincipal) || null,
    maturityDate: (isLiability && data.maturityDate) || null,
  };
}

export async function createAccount(
  prevState: ActionState,
  formData: FormData
): Promise<ActionState> {
  const denied = await requireActionUser();
  if (denied) return denied;

  const raw = {
    accountName: formData.get("accountName") as string,
    accountTypeId: formData.get("accountTypeId") as string,
    accountIdentifier:
      (formData.get("accountIdentifier") as string) || undefined,
    openedDate: (formData.get("openedDate") as string) || undefined,
    initialBalance:
      (formData.get("initialBalance") as string) || undefined,
    liquidityClass:
      (formData.get("liquidityClass") as string) || null,
    originalPrincipal:
      (formData.get("originalPrincipal") as string) || undefined,
    maturityDate: (formData.get("maturityDate") as string) || undefined,
  };

  const result = accountFormSchema.safeParse(raw);

  if (!result.success) {
    return { success: false, errors: buildFieldErrors(result.error.issues), message: "Validation failed" };
  }

  const data = result.data;

  try {
    await auditedTransaction(async (tx) => {
      // An account without loan terms needs no lock: there's nothing to keep off an asset.
      const hasLoanTerms = Boolean(data.originalPrincipal || data.maturityDate);
      const isLiability = hasLoanTerms && (await lockTypeIsLiability(tx, data.accountTypeId)) === true;

      const [inserted] = await tx
        .insert(accounts)
        .values({
          accountName: data.accountName,
          accountTypeId: Number(data.accountTypeId),
          accountIdentifier: data.accountIdentifier || null,
          openedDate: data.openedDate || null,
          liquidityClass: data.liquidityClass ?? null,
          ...loanTermsToSave(data, isLiability),
        })
        .returning({ accountId: accounts.accountId });

      if (
        data.initialBalance &&
        parseFloat(data.initialBalance) !== 0
      ) {
        await tx.insert(transactions).values({
          transactionDescription: "Opening Balance",
          transactionDate: data.openedDate || new Date().toISOString().slice(0, 10),
          accountId: inserted.accountId,
          amount: data.initialBalance,
          relatedAccountId: null,
          transactionTypeId: OPENING_BALANCE_TYPE.id,
          transactionCategoryId: OPENING_BALANCE_CATEGORY.id,
        });

        await rebuildAccountBalance(tx, inserted.accountId);
      }
    });
  } catch (error) {
    return actionFailure(
      "createAccount",
      error,
      "Failed to create account. Please try again."
    );
  }

  revalidateAccountPaths();

  return {
    success: true,
    errors: {},
    message: "Account created successfully",
  };
}

/**
 * Keeps an account's rates and limits (account_terms) on a liability, and inside
 * its dates (Issue #607, ADR 0011): the `refusal` to hand back, or `null` when
 * the account can be saved as `data`. It judges what the save would leave,
 * whether or not a field changed. `isLiability` is the locked target type's, and
 * decides whether the save keeps the account's loan terms (Issue #600).
 *
 * The locks are saveLiabilityTerms' own, in its order: the account FOR NO KEY
 * UPDATE, so a rate change saved at the same moment takes its turn, then the
 * target type (lockTypeIsLiability()). The changes are read in a statement after
 * both, since each statement has its own snapshot: the locking one would miss a
 * change committed while it waited.
 */
async function checkRatesAndLimits(
  tx: Tx,
  accountId: number,
  data: AccountFormData
): Promise<{ refusal: ActionState | null; isLiability: boolean }> {
  await tx.execute(sql`SELECT 1 FROM accounts WHERE account_id = ${accountId} FOR NO KEY UPDATE`);
  const isLiability = await lockTypeIsLiability(tx, data.accountTypeId);
  // A type that's gone fails the UPDATE's foreign key.
  if (isLiability === null) return { refusal: null, isLiability: false };

  // An empty date compares as NULL, which refuses nothing. COALESCE returns it as
  // false, so both flags are the booleans the type says.
  const changes = await tx.execute<{
    first: string | null;
    last: string | null;
    opened_late: boolean;
    closed_early: boolean;
  }>(sql`
    SELECT to_char(min(effective_on), 'YYYY-MM-DD') AS first,
           to_char(max(effective_on), 'YYYY-MM-DD') AS last,
           COALESCE(${data.openedDate || null}::date > min(effective_on), false) AS opened_late,
           COALESCE(${data.closedDate || null}::date < max(effective_on), false) AS closed_early
    FROM account_terms
    WHERE account_id = ${accountId}
  `);
  const { first, last, opened_late, closed_early } = changes.rows[0];
  if (first === null) return { refusal: null, isLiability };

  if (!isLiability) {
    const message = "Remove this account's rates and limits first.";
    return { refusal: { success: false, errors: {}, message }, isLiability };
  }

  const issues: { path: string[]; message: string }[] = [];
  if (opened_late) {
    issues.push({ path: ["openedDate"], message: `Opened date can't be after the first rate change, on ${first}.` });
  }
  if (closed_early) {
    issues.push({ path: ["closedDate"], message: `Closed date can't be before the last rate change, on ${last}.` });
  }
  if (issues.length === 0) return { refusal: null, isLiability };
  return {
    refusal: { success: false, errors: buildFieldErrors(issues), message: "Validation failed" },
    isLiability,
  };
}

export async function updateAccount(
  prevState: ActionState,
  formData: FormData
): Promise<ActionState> {
  const denied = await requireActionUser();
  if (denied) return denied;

  const accountId = parseEntityId(formData.get("accountId"));
  if (accountId === null) {
    return { success: false, errors: {}, message: "Invalid account ID" };
  }

  const raw = {
    accountName: formData.get("accountName") as string,
    accountTypeId: formData.get("accountTypeId") as string,
    accountIdentifier:
      (formData.get("accountIdentifier") as string) || undefined,
    openedDate: (formData.get("openedDate") as string) || undefined,
    closedDate: (formData.get("closedDate") as string) || undefined,
    liquidityClass:
      (formData.get("liquidityClass") as string) || null,
    originalPrincipal:
      (formData.get("originalPrincipal") as string) || undefined,
    maturityDate: (formData.get("maturityDate") as string) || undefined,
  };

  const result = accountFormSchema.safeParse(raw);

  if (!result.success) {
    return { success: false, errors: buildFieldErrors(result.error.issues), message: "Validation failed" };
  }

  const data = result.data;

  let refused: ActionState | null;
  try {
    // One transaction, so the check's locks hold until the UPDATE commits.
    // auditedTransaction also names the actor for the audit trigger (Issue #180).
    refused = await auditedTransaction(async (tx) => {
      const { refusal, isLiability } = await checkRatesAndLimits(tx, accountId, data);
      if (refusal) return refusal;

      await tx
        .update(accounts)
        .set({
          accountName: data.accountName,
          accountTypeId: Number(data.accountTypeId),
          accountIdentifier: data.accountIdentifier || null,
          openedDate: data.openedDate || null,
          closedDate: data.closedDate || null,
          liquidityClass: data.liquidityClass ?? null,
          ...loanTermsToSave(data, isLiability),
        })
        .where(eq(accounts.accountId, accountId));
      return null;
    });
  } catch (error) {
    return actionFailure(
      "updateAccount",
      error,
      "Failed to update account. Please try again."
    );
  }

  if (refused) {
    // The message names a change that another tab may have added, so refresh the
    // page that lists it. Nothing was saved, so the page keeps its rates card.
    revalidatePath(`/accounts/${accountId}/edit`);
    return refused;
  }

  revalidateAccountPaths();

  return {
    success: true,
    errors: {},
    message: "Account updated successfully",
  };
}

export async function deleteAccount(
  prevState: ActionState,
  formData: FormData
): Promise<ActionState> {
  const denied = await requireActionUser();
  if (denied) return denied;

  const accountId = parseEntityId(formData.get("accountId"));
  if (accountId === null) {
    return { success: false, errors: {}, message: "Invalid account ID" };
  }

  try {
    // Check for transactions referencing this account. Inside the try, not
    // before it (Issue #179): a read that fails here — a dropped connection,
    // say — used to escape the action as an unhandled throw rather than the
    // ActionState the form expects. Still outside auditedTransaction, since
    // holding a transaction open across a read buys nothing.
    const txnRows = await db
      .select({ id: transactions.transactionId })
      .from(transactions)
      .where(
        or(
          eq(transactions.accountId, accountId),
          eq(transactions.relatedAccountId, accountId)
        )
      )
      .limit(1);

    if (txnRows.length > 0) {
      return {
        success: false,
        errors: {},
        message:
          "Cannot delete an account that has transactions. Close the account instead by setting a closed date.",
      };
    }

    // A recurring template on the account (Issue #135) would be left pointing
    // at nothing. Its FK is RESTRICT, so the delete would fail anyway; this
    // says why, and what to do.
    const templateRows = await db
      .select({ id: recurringTransactions.recurringTransactionId })
      .from(recurringTransactions)
      .where(
        or(
          eq(recurringTransactions.accountId, accountId),
          eq(recurringTransactions.relatedAccountId, accountId)
        )
      )
      .limit(1);

    if (templateRows.length > 0) {
      return {
        success: false,
        errors: {},
        message:
          "Cannot delete an account used by a recurring transaction. Delete the recurring transaction first.",
      };
    }

    await auditedTransaction(async (tx) => {
      // Clean up any balance history rows
      await tx
        .delete(accountBalanceHistory)
        .where(eq(accountBalanceHistory.accountId, accountId));

      await tx
        .delete(accounts)
        .where(eq(accounts.accountId, accountId));
    });
  } catch (error) {
    return actionFailure(
      "deleteAccount",
      error,
      "Failed to delete account. Please try again."
    );
  }

  revalidateAccountPaths();
  redirect("/accounts");
}
