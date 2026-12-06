import { sql, type SQL } from "drizzle-orm";
import { db } from "@/lib/db";
import type { BudgetPeriod } from "@/lib/validations/budget";

/**
 * The budget caps in force on a date (Issue #542, ADR 0008): for each category
 * with any change on or before it, the latest one. This is the only place that
 * rule is written; read budgets through it, never from budget_caps rows.
 *
 * Returns a parenthesized subquery with the columns `transaction_category_id`,
 * `starts_on`, `period` and `amount`, for the caller to alias:
 *
 *   FROM ${capsInForceOn(sql`CURRENT_DATE`)} c WHERE c.amount IS NOT NULL
 *
 * The date may be any expression: it's cast as a whole, so
 * `date_trunc('month', CURRENT_DATE)::date - 1` needs no parentheses.
 *
 * A row with no amount is a stop, so a caller that wants the budgets in force
 * filters `amount IS NOT NULL`; a category with no row has never had one.
 * The rows come in no useful order, so a caller orders its own.
 *
 * Both sort keys run DESC so that a backward scan of the UNIQUE
 * (transaction_category_id, starts_on) serves the DISTINCT ON with no sort;
 * mixed directions would add one.
 */
export function capsInForceOn(date: SQL): SQL {
  return sql`(
    SELECT DISTINCT ON (transaction_category_id)
           transaction_category_id, starts_on, period, amount
    FROM budget_caps
    WHERE starts_on <= (${date})::date
    ORDER BY transaction_category_id DESC, starts_on DESC
  )`;
}

/** One budget in force, as the Budget tab lists it (Issue #542). */
export interface Budget {
  /** The budget's identity: a category has at most one in force. */
  transactionCategoryId: number;
  category: string;
  period: BudgetPeriod;
  amount: number;
  /** The first day of the month the current cap started, `YYYY-MM-DD`. */
  since: string;
}

/** The month a save applies to, as the page read it (`getBudgetMonth()`). */
export interface BudgetMonth {
  /** `YYYY-MM`, posted back as `loadedMonth`. */
  month: string;
  /** "December 2026", for the dialogs' "Applies from" line. */
  label: string;
  /** The instant the month ends, in epoch milliseconds. */
  endsAt: number;
}

interface BudgetRow {
  [key: string]: unknown;
  transaction_category_id: number;
  transaction_category: string;
  period: BudgetPeriod;
  amount: string;
  since: string;
}

/** The budgets in force today (Postgres's CURRENT_DATE), by category name. */
export async function getBudgets(): Promise<Budget[]> {
  const result = await db.execute<BudgetRow>(sql`
    SELECT c.transaction_category_id,
           tc.transaction_category,
           c.period,
           c.amount::text AS amount,
           c.starts_on::text AS since
    FROM ${capsInForceOn(sql`CURRENT_DATE`)} c
    JOIN transaction_categories tc USING (transaction_category_id)
    WHERE c.amount IS NOT NULL
    ORDER BY tc.transaction_category, c.transaction_category_id
  `);

  return result.rows.map((r) => ({
    transactionCategoryId: r.transaction_category_id,
    category: r.transaction_category,
    period: r.period,
    amount: Number(r.amount),
    since: r.since,
  }));
}

/**
 * The month every budget change applies to: the one holding Postgres's
 * CURRENT_DATE, as lib/actions/budget.ts reads it. `endsAt` is the next
 * month's first midnight in the session's time zone, the moment the actions
 * start refusing this month's `loadedMonth`; the tab's dialogs use it to say
 * so before a save (`monthHasTurned()`).
 */
export async function getBudgetMonth(): Promise<BudgetMonth> {
  const result = await db.execute<{ month: string; label: string; ends_at: string }>(sql`
    SELECT to_char(CURRENT_DATE, 'YYYY-MM') AS month,
           to_char(CURRENT_DATE, 'FMMonth YYYY') AS label,
           (extract(epoch FROM (date_trunc('month', CURRENT_DATE::timestamp) + interval '1 month')::timestamptz)
             * 1000)::bigint::text AS ends_at
  `);
  const row = result.rows[0];
  return { month: row.month, label: row.label, endsAt: Number(row.ends_at) };
}
