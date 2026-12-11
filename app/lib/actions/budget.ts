"use server";

import { revalidatePath } from "next/cache";
import { sql } from "drizzle-orm";
import { auditedTransaction, type Tx } from "@/lib/db/audited";
import { budgetCaps, budgetTotals } from "@/drizzle/schema";
import {
  MONTH_CHANGED_MESSAGE,
  budgetFormSchema,
  budgetStopSchema,
  budgetTotalFormSchema,
  budgetTotalStopSchema,
  type BudgetPeriod,
} from "@/lib/validations/budget";
import { allocatedOn, capsInForceOn, lockBudgets, monthlyShare, totalInForceOn } from "@/lib/queries/budgets";
import { formatCurrency } from "@/lib/format/financial";
import { type ActionState, buildFieldErrors } from "@/lib/actions/utils";
import { actionFailure } from "@/lib/actions/failure";
import { requireActionUser } from "@/lib/auth/guard";

// Budgets (Issue #542, ADR 0008) and the monthly total they fit inside
// (Issue #554, ADR 0009). A budget is a category's cap, kept in budget_caps as
// dated changes; the total is kept in budget_totals the same way. Every change
// starts this month: add, edit and stop each write, replace or remove the
// current month's row only, so earlier months keep what they had.
//
// A category budget's add, edit and stop run saveChange() in one transaction:
//   1. Refuse a save for a month that has ended since the dialog loaded.
//   2. Take the budget lock (lockBudgets()), so budget saves take turns and
//      the figures read next are settled. Then lock the category row FOR NO
//      KEY UPDATE, so a category delete (FOR UPDATE) waits or is waited on.
//      Not FOR UPDATE: that would also hold up every transactions write on
//      the category, which takes FOR KEY SHARE for its foreign key.
//   3. Read today's cap and last month's through capsInForceOn(), and whether
//      the target equals each, compared in SQL so 600 equals a stored 600.00;
//      and the total in force, allocated, and the shares (monthlyShare()).
//   4. Refuse a create over a budget in force, or an edit or stop without one.
//   5. Refuse a change that takes allocated past the total in force, unless
//      it doesn't raise allocated: after a rollback to a version without this
//      check allocated can already be over, and lowering it must still save.
//   6. Write exactly one thing, or nothing: the audit trigger logs an UPDATE
//      even when no value changes, so a no-op edit returns before writing.
//
// The total's set, edit and stop run saveTotalChange(), the same steps with
// the budget lock alone, and step 5 the other way round: a total below
// allocated is refused unless it doesn't lower the total.
//
// Module-private helpers only: a "use server" module may export nothing but
// async actions, and validation-contract.test.ts holds each export to a
// registry row.

const BUDGET_PATH = "/dashboard/accounting/budget";

/** The first day of the month holding CURRENT_DATE, independent of TimeZone. */
const THIS_MONTH = sql`date_trunc('month', CURRENT_DATE::timestamp)::date`;

/** A cap, or `null` and `null` for a stop. */
type Target = { period: BudgetPeriod | null; amount: string | null };

type Mode = "create" | "update" | "stop";

/** Step 1's refusal, or `null` while the dialog's month is still this month. */
async function monthHasChanged(tx: Tx, loadedMonth: string): Promise<ActionState | null> {
  const month = await tx.execute<{ month: string }>(sql`SELECT to_char(CURRENT_DATE, 'YYYY-MM') AS month`);
  if (month.rows[0].month === loadedMonth) return null;
  return { success: false, errors: {}, message: MONTH_CHANGED_MESSAGE };
}

/**
 * Field errors, as the other actions return them. loadedMonth is a hidden
 * input with nowhere to show its error, so its text becomes the message.
 */
function validationFailure(issues: Parameters<typeof buildFieldErrors>[0]): ActionState {
  const errors = buildFieldErrors(issues);
  return { success: false, errors, message: errors.loadedMonth?.[0] ?? "Validation failed" };
}

/**
 * A refusal about the amount: under the dialog's amount field, and as the
 * message for its toast.
 */
function amountRefusal(message: string): ActionState {
  return { success: false, errors: buildFieldErrors([{ path: ["amount"], message }]), message };
}

/**
 * Why a category budget doesn't fit: what's available to it a month, and a
 * year too when the period being saved is yearly. A yearly cap fits exactly
 * when it's at most 12 times the monthly figure, so that product is exact.
 * With nothing left (the total fully allocated, or over after a rollback, and
 * the budget new) it gives no figure, so no $0.00 is offered.
 */
function overTotalMessage(period: BudgetPeriod | null, room: string | null, roomYearly: string | null): string {
  if (room === null || Number(room) <= 0) {
    return "This budget would go over the monthly total, and nothing is left in it for this budget.";
  }
  const yearly = period === "year" && roomYearly !== null ? `, ${formatCurrency(Number(roomYearly))} a year` : "";
  return `This budget would go over the monthly total. Up to ${formatCurrency(Number(room))} a month is available for it${yearly}.`;
}

/**
 * Steps 1 to 6 above for a category budget. Returns the refusal to hand back,
 * or `null` once the change is saved (or needed no write).
 */
async function saveChange(
  tx: Tx,
  mode: Mode,
  categoryId: number,
  loadedMonth: string,
  target: Target
): Promise<ActionState | null> {
  const stale = await monthHasChanged(tx, loadedMonth);
  if (stale) return stale;

  await lockBudgets(tx);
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
  // a month with no budget. A share of NULL (none, or a stop) counts 0.
  //
  // `over` is step 5's refusal: a total in force, and the new allocated over
  // it and over the current one. The new allocated is allocated less this
  // category's share plus the target's, so it's over the current one exactly
  // when the target's share is over the category's. `room` is the most the
  // category may take: the total less allocated, plus its own share, since an
  // edit gives that back. Over-allocated after a rollback, that can be less
  // than its own share, which the no-worse rule still saves, so it's at least
  // that share.
  const targetRow = sql`(${target.period}::text, ${target.amount}::numeric)`;
  const state = await tx.execute<{
    in_force: boolean;
    equals_today: boolean;
    equals_last: boolean;
    over: boolean;
    room: string | null;
    room_yearly: string | null;
  }>(sql`
    SELECT today_cap.amount IS NOT NULL AS in_force,
           (today_cap.period, today_cap.amount) IS NOT DISTINCT FROM ${targetRow} AS equals_today,
           (last_cap.period, last_cap.amount) IS NOT DISTINCT FROM ${targetRow} AS equals_last,
           COALESCE(a.allocated - s.today_share + s.target_share > total.amount
                    AND s.target_share > s.today_share, false) AS over,
           GREATEST(total.amount - a.allocated + s.today_share, s.today_share)::text AS room,
           (GREATEST(total.amount - a.allocated + s.today_share, s.today_share) * 12)::text AS room_yearly
    FROM (SELECT ${categoryId}::int AS transaction_category_id) category
    LEFT JOIN ${capsInForceOn(sql`CURRENT_DATE`)} today_cap USING (transaction_category_id)
    LEFT JOIN ${capsInForceOn(sql`${THIS_MONTH} - 1`)} last_cap USING (transaction_category_id)
    CROSS JOIN (SELECT ${target.period}::text AS period, ${target.amount}::numeric AS amount) target
    CROSS JOIN LATERAL (
      SELECT COALESCE(${monthlyShare("today_cap")}, 0) AS today_share,
             COALESCE(${monthlyShare("target")}, 0) AS target_share
    ) s
    CROSS JOIN (SELECT ${allocatedOn(sql`CURRENT_DATE`)} AS allocated) a
    LEFT JOIN ${totalInForceOn(sql`CURRENT_DATE`)} total ON total.amount IS NOT NULL
  `);
  const { in_force, equals_today, equals_last, over, room, room_yearly } = state.rows[0];

  if (mode === "create" && in_force) {
    return { success: false, errors: {}, message: "This category already has a budget." };
  }
  if (mode !== "create" && !in_force) {
    return { success: false, errors: {}, message: "Budget not found" };
  }

  if (equals_today) return null;

  // Before the undo below: going back to last month's cap can raise allocated too.
  if (over) return amountRefusal(overTotalMessage(target.period, room, room_yearly));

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

/**
 * The same steps for the monthly total, whose `amount` is `null` for a stop.
 * There's one total, so the budget lock alone covers it.
 */
async function saveTotalChange(
  tx: Tx,
  mode: Mode,
  loadedMonth: string,
  amount: string | null
): Promise<ActionState | null> {
  const stale = await monthHasChanged(tx, loadedMonth);
  if (stale) return stale;

  await lockBudgets(tx);

  // No total, and a stop, both read as NULL, so a stop "equals" a month with
  // no total. `below` is the refusal: under what's allocated, and lower than
  // the total in force (the "no worse" rule; with none, any total is lower).
  const target = sql`${amount}::numeric`;
  const state = await tx.execute<{
    in_force: boolean;
    equals_today: boolean;
    equals_last: boolean;
    below: boolean;
    allocated: string;
  }>(sql`
    SELECT today_total.amount IS NOT NULL AS in_force,
           today_total.amount IS NOT DISTINCT FROM ${target} AS equals_today,
           last_total.amount IS NOT DISTINCT FROM ${target} AS equals_last,
           COALESCE(${target} < a.allocated
                    AND (today_total.amount IS NULL OR ${target} < today_total.amount), false) AS below,
           a.allocated::text AS allocated
    FROM (SELECT ${allocatedOn(sql`CURRENT_DATE`)} AS allocated) a
    LEFT JOIN ${totalInForceOn(sql`CURRENT_DATE`)} today_total ON true
    LEFT JOIN ${totalInForceOn(sql`${THIS_MONTH} - 1`)} last_total ON true
  `);
  const { in_force, equals_today, equals_last, below, allocated } = state.rows[0];

  if (mode === "create" && in_force) {
    return { success: false, errors: {}, message: "A monthly total is already set." };
  }
  if (mode !== "create" && !in_force) {
    return { success: false, errors: {}, message: "Monthly total not found" };
  }

  if (equals_today) return null;

  if (below) {
    return amountRefusal(
      `The total can't be less than the ${formatCurrency(Number(allocated))} allocated to category budgets.`
    );
  }

  if (equals_last) {
    // As for a cap: undo this month's row, and last month's total carries on.
    await tx.execute(sql`DELETE FROM budget_totals WHERE starts_on = ${THIS_MONTH}`);
    return null;
  }

  await tx
    .insert(budgetTotals)
    .values({ startsOn: THIS_MONTH, amount })
    .onConflictDoUpdate({ target: budgetTotals.startsOn, set: { amount: sql`excluded.amount` } });
  return null;
}

interface Change {
  /** The action's name, for the log line actionFailure() writes. */
  action: string;
  failureMessage: string;
  successMessage: string;
  /** saveChange() or saveTotalChange(), bound to the change. */
  save: (tx: Tx) => Promise<ActionState | null>;
}

/** Runs a change's save in an audited transaction and shapes the result. */
async function runChange(change: Change): Promise<ActionState> {
  let refused: ActionState | null = null;
  try {
    await auditedTransaction(async (tx) => {
      refused = await change.save(tx);
    });
  } catch (error) {
    return actionFailure(change.action, error, change.failureMessage);
  }

  // A refusal revalidates too: it usually means the page was out of date (a
  // total set or a budget added in another tab), and the page should then
  // stop offering what was just refused (Issue #554).
  revalidatePath(BUDGET_PATH);
  if (refused) return refused;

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
    save: (tx) => saveChange(tx, "create", Number(transactionCategoryId), loadedMonth, { period, amount }),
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
    save: (tx) => saveChange(tx, "update", Number(transactionCategoryId), loadedMonth, { period, amount }),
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
    save: (tx) => saveChange(tx, "stop", Number(transactionCategoryId), loadedMonth, { period: null, amount: null }),
  });
}

function readTotalFields(formData: FormData) {
  return {
    amount: formData.get("amount") as string,
    loadedMonth: formData.get("loadedMonth") as string,
  };
}

/** Sets the monthly total from this month on, when none is in force. */
export async function createBudgetTotal(prevState: ActionState, formData: FormData): Promise<ActionState> {
  const denied = await requireActionUser();
  if (denied) return denied;

  const result = budgetTotalFormSchema.safeParse(readTotalFields(formData));
  if (!result.success) return validationFailure(result.error.issues);

  const { amount, loadedMonth } = result.data;
  return runChange({
    action: "createBudgetTotal",
    failureMessage: "Failed to save the monthly total. Please try again.",
    successMessage: "Monthly total saved",
    save: (tx) => saveTotalChange(tx, "create", loadedMonth, amount),
  });
}

/** Changes the monthly total from this month on. Earlier months keep theirs. */
export async function updateBudgetTotal(prevState: ActionState, formData: FormData): Promise<ActionState> {
  const denied = await requireActionUser();
  if (denied) return denied;

  const result = budgetTotalFormSchema.safeParse(readTotalFields(formData));
  if (!result.success) return validationFailure(result.error.issues);

  const { amount, loadedMonth } = result.data;
  return runChange({
    action: "updateBudgetTotal",
    failureMessage: "Failed to update the monthly total. Please try again.",
    successMessage: "Monthly total updated",
    save: (tx) => saveTotalChange(tx, "update", loadedMonth, amount),
  });
}

/**
 * Stops the monthly total from this month on, so category budgets can be any
 * amount. Never refused for what's allocated. Earlier months keep their total.
 */
export async function stopBudgetTotal(prevState: ActionState, formData: FormData): Promise<ActionState> {
  const denied = await requireActionUser();
  if (denied) return denied;

  const result = budgetTotalStopSchema.safeParse({ loadedMonth: formData.get("loadedMonth") as string });
  if (!result.success) return validationFailure(result.error.issues);

  const { loadedMonth } = result.data;
  return runChange({
    action: "stopBudgetTotal",
    failureMessage: "Failed to stop the monthly total. Please try again.",
    successMessage: "Monthly total stopped",
    save: (tx) => saveTotalChange(tx, "stop", loadedMonth, null),
  });
}
