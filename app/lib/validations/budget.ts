import { z } from "zod/v4";
import { transactionFieldShapes } from "@/lib/validations/transaction";

/**
 * Validation for the budget actions (Issue #542, ADR 0008): what the form
 * alone can answer. Whether the month has turned and whether the category
 * has a budget in force need the database, and lib/actions/budget.ts reads
 * them inside its transaction. Every `z.string(...)` carries an authored
 * message (docs/input-validation.md).
 */

/**
 * The periods a cap can cover. drizzle/schema.ts spells the same list out in
 * budget_caps_period_check, and tests/unit/validations/budget.test.ts pins the
 * two equal.
 */
export const BUDGET_PERIODS = ["month", "year"] as const;

export type BudgetPeriod = (typeof BUDGET_PERIODS)[number];

/**
 * Why a save for a month that has since ended is refused: the actions return
 * it, and a dialog opened after the month ends shows it in place of saving.
 */
export const MONTH_CHANGED_MESSAGE = "The month has changed. Reload to see this month's budgets.";

const AMOUNT_MESSAGE = "Enter a positive dollar amount (e.g. 600 or 99.50)";
const RELOAD_MESSAGE = "Reload the page and try again";

/**
 * The month the dialog showed, `YYYY-MM`, posted as a hidden field. A save
 * for a month that has since ended is refused rather than written into the
 * next one (AC11).
 */
const loadedMonth = z.string(RELOAD_MESSAGE).regex(/^\d{4}-(0[1-9]|1[0-2])$/, RELOAD_MESSAGE);

/**
 * A cap or a monthly total: the transaction amount rule
 * (lib/validations/transaction.ts), without the sign, then held above zero as
 * budget_caps_amount_positive and budget_totals_amount_positive are.
 */
const budgetAmount = z
  .string("Amount is required")
  .min(1, "Amount is required")
  .regex(/^\d{1,13}(\.\d{1,2})?$/, AMOUNT_MESSAGE)
  .refine((val) => Number(val) > 0, { message: AMOUNT_MESSAGE });

export const budgetFormSchema = z.object({
  // A budget's identity is its category: create picks it, edit names it.
  transactionCategoryId: transactionFieldShapes.transactionCategoryId,
  period: z.enum(BUDGET_PERIODS, "Choose monthly or yearly"),
  amount: budgetAmount,
  loadedMonth,
});

export type BudgetFormData = z.infer<typeof budgetFormSchema>;

export const budgetStopSchema = z.object({
  transactionCategoryId: transactionFieldShapes.transactionCategoryId,
  loadedMonth,
});

/**
 * The monthly total (Issue #554). There's one, so no id names it, and it's
 * monthly, so no period. Whether one is in force, and whether it covers what's
 * allocated, are the actions' to read.
 */
export const budgetTotalFormSchema = z.object({ amount: budgetAmount, loadedMonth });

export const budgetTotalStopSchema = z.object({ loadedMonth });
