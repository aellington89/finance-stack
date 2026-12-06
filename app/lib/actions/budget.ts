"use server";

import { revalidatePath } from "next/cache";
import { sql } from "drizzle-orm";
import { auditedTransaction, type Tx } from "@/lib/db/audited";
import { budgetCaps } from "@/drizzle/schema";
import { budgetFormSchema, budgetStopSchema, type BudgetPeriod } from "@/lib/validations/budget";
import { capsInForceOn } from "@/lib/queries/budgets";
import { type ActionState, buildFieldErrors } from "@/lib/actions/utils";
import { actionFailure } from "@/lib/actions/failure";
import { requireActionUser } from "@/lib/auth/guard";

// Budgets (Issue #542, ADR 0008). A budget is a category's cap, kept in
// budget_caps as dated changes, and every change starts this month: add, edit
// and stop each write, replace or remove the current month's row only, so
// earlier months keep the cap they had.
//
// All three run saveChange() in one transaction:
//   1. Refuse a save for a month that has ended since the dialog loaded.
//   2. Lock the category row FOR NO KEY UPDATE, so two saves for one category
//      take turns, and a category delete (FOR UPDATE) waits or is waited on.
//      Not FOR UPDATE: that would also hold up every transactions write on
//      the category, which takes FOR KEY SHARE for its foreign key.
//   3. Read today's cap and last month's through capsInForceOn(), and whether
//      the target equals each, compared in SQL so 600 equals a stored 600.00.
//   4. Refuse a create over a budget in force, or an edit or stop without one.
//   5. Write exactly one thing, or nothing: the audit trigger logs an UPDATE
//      even when no value changes, so a no-op edit returns before writing.
//
// Module-private helpers only: a "use server" module may export nothing but
// async actions, and validation-contract.test.ts holds each export to a
// registry row.

const BUDGET_PATH = "/dashboard/accounting/budget";

const MONTH_CHANGED = "The month has changed. Reload to see this month's budgets.";

/** The first day of the month holding CURRENT_DATE, independent of TimeZone. */
const THIS_MONTH = sql`date_trunc('month', CURRENT_DATE::timestamp)::date`;

/** A cap, or `null` and `null` for a stop. */
type Target = { period: BudgetPeriod | null; amount: string | null };

type Mode = "create" | "update" | "stop";

/**
 * Field errors, as the other actions return them. loadedMonth is a hidden
 * input with nowhere to show its error, so its text becomes the message.
 */
function validationFailure(issues: Parameters<typeof buildFieldErrors>[0]): ActionState {
  const errors = buildFieldErrors(issues);
  return { success: false, errors, message: errors.loadedMonth?.[0] ?? "Validation failed" };
}

/**
 * Steps 1 to 5 above. Returns the refusal to hand back, or `null` once the
 * change is saved (or needed no write).
 */
async function saveChange(
  tx: Tx,
  mode: Mode,
  categoryId: number,
  loadedMonth: string,
  target: Target
): Promise<ActionState | null> {
  const month = await tx.execute<{ month: string }>(sql`SELECT to_char(CURRENT_DATE, 'YYYY-MM') AS month`);
  if (month.rows[0].month !== loadedMonth) {
    return { success: false, errors: {}, message: MONTH_CHANGED };
  }

  const category = await tx.execute(sql`
    SELECT 1 FROM transaction_categories
    WHERE transaction_category_id = ${categoryId}
    FOR NO KEY UPDATE
  `);
  if (category.rows.length === 0) {
    // As the message too: the Stop dialog has no category field to show it on.
    return {
      success: false,
      errors: buildFieldErrors([{ path: ["transactionCategoryId"], message: "Category not found" }]),
      message: "Category not found",
    };
  }

  // No cap in force and a stop both read as (NULL, NULL), so a stop "equals"
  // a month with no budget.
  const targetRow = sql`(${target.period}::text, ${target.amount}::numeric)`;
  const state = await tx.execute<{ in_force: boolean; equals_today: boolean; equals_last: boolean }>(sql`
    SELECT today_cap.amount IS NOT NULL AS in_force,
           (today_cap.period, today_cap.amount) IS NOT DISTINCT FROM ${targetRow} AS equals_today,
           (last_cap.period, last_cap.amount) IS NOT DISTINCT FROM ${targetRow} AS equals_last
    FROM (SELECT ${categoryId}::int AS transaction_category_id) category
    LEFT JOIN ${capsInForceOn(sql`CURRENT_DATE`)} today_cap USING (transaction_category_id)
    LEFT JOIN ${capsInForceOn(sql`${THIS_MONTH} - 1`)} last_cap USING (transaction_category_id)
  `);
  const { in_force, equals_today, equals_last } = state.rows[0];

  if (mode === "create" && in_force) {
    return { success: false, errors: {}, message: "This category already has a budget." };
  }
  if (mode !== "create" && !in_force) {
    return { success: false, errors: {}, message: "Budget not found" };
  }

  if (equals_today) return null;

  if (equals_last) {
    // Today's cap differs from last month's, so it comes from this month's
    // row: undo it, and the category carries last month's cap again.
    await tx.execute(sql`
      DELETE FROM budget_caps
      WHERE transaction_category_id = ${categoryId} AND starts_on = ${THIS_MONTH}
    `);
    return null;
  }

  await tx
    .insert(budgetCaps)
    .values({ transactionCategoryId: categoryId, startsOn: THIS_MONTH, period: target.period, amount: target.amount })
    .onConflictDoUpdate({
      target: [budgetCaps.transactionCategoryId, budgetCaps.startsOn],
      set: { period: sql`excluded.period`, amount: sql`excluded.amount` },
    });
  return null;
}

interface Change {
  /** The action's name, for the log line actionFailure() writes. */
  action: string;
  failureMessage: string;
  successMessage: string;
  mode: Mode;
  categoryId: string;
  loadedMonth: string;
  target: Target;
}

/** Runs saveChange() in an audited transaction and shapes the result. */
async function runChange(change: Change): Promise<ActionState> {
  let refused: ActionState | null = null;
  try {
    await auditedTransaction(async (tx) => {
      refused = await saveChange(tx, change.mode, Number(change.categoryId), change.loadedMonth, change.target);
    });
  } catch (error) {
    return actionFailure(change.action, error, change.failureMessage);
  }

  if (refused) return refused;

  revalidatePath(BUDGET_PATH);
  return { success: true, errors: {}, message: change.successMessage };
}

function readBudgetFields(formData: FormData) {
  return {
    transactionCategoryId: formData.get("transactionCategoryId") as string,
    period: formData.get("period") as string,
    amount: formData.get("amount") as string,
    loadedMonth: formData.get("loadedMonth") as string,
  };
}

export async function createBudget(prevState: ActionState, formData: FormData): Promise<ActionState> {
  const denied = await requireActionUser();
  if (denied) return denied;

  const result = budgetFormSchema.safeParse(readBudgetFields(formData));
  if (!result.success) return validationFailure(result.error.issues);

  const { transactionCategoryId, period, amount, loadedMonth } = result.data;
  return runChange({
    action: "createBudget",
    failureMessage: "Failed to save budget. Please try again.",
    successMessage: "Budget saved",
    mode: "create",
    categoryId: transactionCategoryId,
    loadedMonth,
    target: { period, amount },
  });
}

/**
 * Changes the period and the amount. The category is the budget's identity,
 * so it names which budget to change and can't itself change.
 */
export async function updateBudget(prevState: ActionState, formData: FormData): Promise<ActionState> {
  const denied = await requireActionUser();
  if (denied) return denied;

  const result = budgetFormSchema.safeParse(readBudgetFields(formData));
  if (!result.success) return validationFailure(result.error.issues);

  const { transactionCategoryId, period, amount, loadedMonth } = result.data;
  return runChange({
    action: "updateBudget",
    failureMessage: "Failed to update budget. Please try again.",
    successMessage: "Budget updated",
    mode: "update",
    categoryId: transactionCategoryId,
    loadedMonth,
    target: { period, amount },
  });
}

/** Stops the budget from this month on. Earlier months keep their cap. */
export async function stopBudget(prevState: ActionState, formData: FormData): Promise<ActionState> {
  const denied = await requireActionUser();
  if (denied) return denied;

  const result = budgetStopSchema.safeParse({
    transactionCategoryId: formData.get("transactionCategoryId") as string,
    loadedMonth: formData.get("loadedMonth") as string,
  });
  if (!result.success) return validationFailure(result.error.issues);

  const { transactionCategoryId, loadedMonth } = result.data;
  return runChange({
    action: "stopBudget",
    failureMessage: "Failed to stop budget. Please try again.",
    successMessage: "Budget stopped",
    mode: "stop",
    categoryId: transactionCategoryId,
    loadedMonth,
    target: { period: null, amount: null },
  });
}
