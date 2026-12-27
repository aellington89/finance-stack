import { sql, type SQL } from "drizzle-orm";
import { db } from "@/lib/db";
import { EXPENSE_TYPE, REFUND_TYPE } from "@/lib/constants/reference-ids";
import type { BudgetPeriod } from "@/lib/validations/budget";

/**
 * The budget caps in force on a date (Issue #542, ADR 0008): for each category
 * with any change on or before it, the latest one. This is the only place that
 * rule is written; read budgets through it, never from budget_caps rows.
 * The one exception reads the history's extent, not budgets:
 * `getEarliestBudgetMonths()` (Issues #544, #555).
 *
 * Returns a parenthesized subquery with the columns `transaction_category_id`,
 * `starts_on`, `period` and `amount`, for the caller to alias:
 *
 *   FROM ${capsInForceOn(sql`CURRENT_DATE`)} c WHERE c.amount IS NOT NULL
 *
 * The date may be any expression: it's cast as a whole, so
 * `date_trunc('month', CURRENT_DATE::timestamp)::date - 1` needs no parentheses.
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

/**
 * A budget's monthly share (Issue #554, ADR 0009): what it takes from the
 * monthly total. A monthly budget's share is its cap; a yearly one's is its cap
 * divided by 12, rounded up to the cent, so twelve months of the total always
 * cover it ($1,000.00 a year counts $83.34). This is the only place that rule
 * is written: the figures the Budget tab shows and the checks that refuse a
 * save all read it, through `allocatedOn()` or directly, so what's shown is
 * what's compared.
 *
 * `alias` names a row with `period` and `amount` columns, a `capsInForceOn()`
 * row as a rule; a stop's row gives `NULL`. The result is `numeric(15,2)`: the
 * value is already whole cents, so the cast rounds nothing, and it reads
 * `83.34` rather than `83.3400000000000000`.
 */
export function monthlyShare(alias: string): SQL {
  const row = sql.identifier(alias);
  return sql`CASE ${row}.period
    WHEN 'year' THEN (ceil(${row}.amount * 100 / 12) / 100)::numeric(15,2)
    ELSE ${row}.amount
  END`;
}

/**
 * Spending (Issue #543): Expense transactions minus Refund ones, each taken as
 * a magnitude as the Expenses KPI takes them (`sumAmountByType()`), 0 with
 * none. This is the only place that rule is written: the category gauges
 * (`budgetProgressOn()`), the month-by-month chart (`getBudgetMonths()`, Issue
 * #560) and the monthly total's gauge (`budgetTotalProgressOn()`, Issue #555)
 * all read it, so they count the same transactions.
 *
 * `alias` names a `transactions` row. Any other type gives `NULL`, which `SUM`
 * skips, so a caller's filter on the two types is only an index aid. An
 * aggregate, `numeric`.
 */
export function netSpending(alias: string): SQL {
  const t = sql.identifier(alias);
  return sql`COALESCE(SUM(CASE ${t}.transaction_type_id
                            WHEN ${EXPENSE_TYPE.id} THEN ABS(${t}.amount)
                            WHEN ${REFUND_TYPE.id} THEN -ABS(${t}.amount) END), 0)`;
}

/**
 * Whether a transaction is dated in a budget's window (Issues #543, #560): the
 * period holding `asOf`, the calendar month for a monthly budget and the
 * calendar year for a yearly one. This is the only place that rule is written:
 * the gauges (`budgetProgressOn()`) and the month-by-month chart
 * (`getBudgetMonths()`) both read it.
 *
 * `before`, when given, is an exclusive end: a transaction then counts only
 * when it's also dated before it. Passing the next month's first day gives a
 * yearly budget its year to date; a monthly one's window ends there anyway.
 *
 * `transaction` names a `transactions` row, and `budget` a `capsInForceOn()`
 * one: its `period` is `month` or `year`, both a `date_trunc` unit and an
 * interval unit. `asOf` and `before` may be any date expressions, each cast
 * whole as `capsInForceOn()` casts it. The window truncates a `timestamp`: on a
 * bare `date`, `date_trunc` takes the `timestamptz` overload and the session
 * TimeZone.
 */
export function inBudgetWindow(transaction: string, budget: string, asOf: SQL, before?: SQL): SQL {
  const date = sql`${sql.identifier(transaction)}.transaction_date`;
  const period = sql`${sql.identifier(budget)}.period`;
  const start = sql`date_trunc(${period}, (${asOf})::date::timestamp)`;
  const window = sql`${date} >= ${start}::date
     AND ${date} < (${start} + ('1 ' || ${period})::interval)::date`;
  return before === undefined ? window : sql`${window} AND ${date} < (${before})::date`;
}

/**
 * The amount allocated to category budgets on a date (Issue #554): the sum of
 * the monthly shares of the caps in force (`capsInForceOn()`,
 * `monthlyShare()`), 0 with none. A parenthesized scalar subquery, `numeric`;
 * the date is cast whole, as `capsInForceOn()` casts it.
 */
export function allocatedOn(date: SQL): SQL {
  return sql`(
    SELECT COALESCE(SUM(${monthlyShare("c")}), 0)
    FROM ${capsInForceOn(date)} c
    WHERE c.amount IS NOT NULL
  )`;
}

/**
 * The monthly total in force on a date (Issue #554, ADR 0009): the
 * budget_totals row with the latest `starts_on` on or before it. This is the
 * only place that rule is written; read the total through it, never from
 * budget_totals rows. The one exception reads the history's extent, not the
 * total: `getEarliestBudgetMonths()` (Issue #555).
 *
 * Returns a parenthesized subquery of no rows or one, with the columns
 * `starts_on` and `amount`, for the caller to alias. No row means no total has
 * ever started; a row with no amount is a stop. Either way, no total is in
 * force, so a caller that wants one filters `amount IS NOT NULL`. The date may
 * be any expression, cast whole. A backward scan of the UNIQUE on `starts_on`
 * serves the ORDER BY with no sort.
 */
export function totalInForceOn(date: SQL): SQL {
  return sql`(
    SELECT starts_on, amount
    FROM budget_totals
    WHERE starts_on <= (${date})::date
    ORDER BY starts_on DESC
    LIMIT 1
  )`;
}

/**
 * The advisory-lock key for budget saves (Issue #554, ADR 0009):
 * `pg_advisory_xact_lock(BUDGET_LOCK_NAMESPACE, 0)`. Arbitrary, but fixed and
 * used for nothing else in the app, as `REBUILD_LOCK_NAMESPACE` is.
 */
export const BUDGET_LOCK_NAMESPACE = 554_001;

/**
 * How long a budget save waits for another before giving up loudly. Saves take
 * milliseconds; this only turns a stuck holder (a session idle in transaction)
 * into a reported failure rather than a request that hangs.
 */
export const BUDGET_LOCK_TIMEOUT = "15s";

/**
 * Makes budget saves take turns, app-wide, for the rest of the enclosing
 * transaction (Issue #554, ADR 0009). Every category budget save and every
 * monthly total save takes it first, then reads allocated and the total, so
 * two saves can't each fit and together go over. Anything new that changes
 * allocated or the total must take it too, before anything else it locks: a
 * category save takes it before its category row, and nothing takes them the
 * other way round, so no two transactions wait on each other. A category
 * delete needs none: it's refused while a budget is in force, so it can't
 * change allocated.
 *
 * Not a function of lib/actions/budget.ts: a "use server" module exports
 * actions only. The wait is bounded by `lockTimeout`, applied to this one
 * statement and then restored, as `lockAccountBalance()` bounds its own. A
 * timeout raises SQLSTATE 55P03, which aborts the transaction, and the action
 * reports it as a failure.
 */
export async function lockBudgets(
  tx: Pick<typeof db, "execute">,
  options: { lockTimeout?: string } = {}
): Promise<void> {
  const previous = await tx.execute<{ lock_timeout: string }>(
    sql`SELECT current_setting('lock_timeout') AS lock_timeout`
  );
  await tx.execute(sql`SELECT set_config('lock_timeout', ${options.lockTimeout ?? BUDGET_LOCK_TIMEOUT}, true)`);
  await tx.execute(sql`SELECT pg_advisory_xact_lock(${BUDGET_LOCK_NAMESPACE}::integer, 0)`);
  await tx.execute(sql`SELECT set_config('lock_timeout', ${previous.rows[0].lock_timeout}, true)`);
}

/** One budget in force, as the Budget tab lists it (Issue #542). */
export interface Budget {
  /** The budget's identity: a category has at most one in force. */
  transactionCategoryId: number;
  category: string;
  period: BudgetPeriod;
  amount: number;
  /** What it takes from the monthly total (`monthlyShare()`, Issue #554). */
  monthlyShare: number;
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
  monthly_share: string;
  since: string;
}

/**
 * The budgets in force in `month` (`YYYY-MM`), by category name. The page
 * passes the month `getBudgetMonth()` read, as it does to
 * `getBudgetProgress()`, so the list and the cards can't fall either side of a
 * month's turn. Its first day stands for the whole month, since a cap always
 * starts on one.
 */
export async function getBudgets(month: string): Promise<Budget[]> {
  const result = await db.execute<BudgetRow>(sql`
    SELECT c.transaction_category_id,
           tc.transaction_category,
           c.period,
           c.amount::text AS amount,
           (${monthlyShare("c")})::text AS monthly_share,
           c.starts_on::text AS since
    FROM ${capsInForceOn(sql`to_date(${month}, 'YYYY-MM')`)} c
    JOIN transaction_categories tc USING (transaction_category_id)
    WHERE c.amount IS NOT NULL
    ORDER BY tc.transaction_category, c.transaction_category_id
  `);

  return result.rows.map((r) => ({
    transactionCategoryId: r.transaction_category_id,
    category: r.transaction_category,
    period: r.period,
    amount: Number(r.amount),
    monthlyShare: Number(r.monthly_share),
    since: r.since,
  }));
}

/** The monthly total and what's allocated against it (Issue #554). */
export interface BudgetTotal {
  /** The total in force, or `null` when none is set (never set, or stopped). */
  total: number | null;
  /** The sum of the category budgets' monthly shares (`allocatedOn()`). */
  allocated: number;
  /** `total - allocated`, negative when over; `null` with no total. */
  available: number | null;
  /** The first day of the month the total started, `YYYY-MM-DD`; `null` with none. */
  since: string | null;
}

interface BudgetTotalRow {
  [key: string]: unknown;
  total: string | null;
  allocated: string;
  available: string | null;
  since: string | null;
}

/**
 * The monthly total in force in `month` (`YYYY-MM`), allocated, and what's
 * left, in one query, so the three can't disagree. The page passes the month
 * `getBudgetMonth()` read, as it does to `getBudgets()`; the month's first day
 * stands for it, since every change starts on one. Available is worked out in
 * SQL, as `numeric`, so no float rounding reaches it.
 */
export async function getBudgetTotal(month: string): Promise<BudgetTotal> {
  const on = sql`to_date(${month}, 'YYYY-MM')`;
  const result = await db.execute<BudgetTotalRow>(sql`
    SELECT t.amount::text AS total,
           a.allocated::text AS allocated,
           (t.amount - a.allocated)::text AS available,
           t.starts_on::text AS since
    FROM (SELECT ${allocatedOn(on)} AS allocated) a
    LEFT JOIN ${totalInForceOn(on)} t ON t.amount IS NOT NULL
  `);
  const row = result.rows[0];
  return {
    total: row.total === null ? null : Number(row.total),
    allocated: Number(row.allocated),
    available: row.available === null ? null : Number(row.available),
    since: row.since,
  };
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

/** What one budget in force has spent in its current period (Issue #543). */
export interface BudgetProgress {
  transactionCategoryId: number;
  category: string;
  period: BudgetPeriod;
  cap: number;
  /** Expense minus Refund, as magnitudes; negative when refunds exceed spending. */
  actual: number;
}

interface BudgetProgressRow {
  [key: string]: unknown;
  transaction_category_id: number;
  category: string;
  period: BudgetPeriod;
  cap: string;
  actual: string;
}

/**
 * Each budget in force on `asOf` (`capsInForceOn()`), and what its category
 * spent in the period holding that date: the calendar month for a monthly
 * budget, the calendar year for a yearly one. The whole period counts, so a
 * transaction dated after `asOf` in it does too, and the period is judged by
 * the cap in force on `asOf` (ADR 0008).
 *
 * Spending is the category's Expense transactions minus its Refund ones
 * (`netSpending()`); no other type counts. It reads `transactions`, since no
 * joined name is needed.
 *
 * `before`, when given, ends the period early (`inBudgetWindow()`).
 * `getBudgetProgressThrough()` passes the next month's first day, so a yearly
 * budget counts its year to date. Without it, the whole period counts (#543).
 *
 * `asOf` and `before` may be any date expressions, each cast whole.
 * `getBudgetProgress()` passes CURRENT_DATE, or the first day of the month it's
 * given; any day of a month gives the same caps and windows, since a cap
 * starts on a month's first day. The rows come in no order; the caller orders
 * its own.
 */
export async function budgetProgressOn(asOf: SQL, before?: SQL): Promise<BudgetProgress[]> {
  const result = await db.execute<BudgetProgressRow>(sql`
    SELECT b.transaction_category_id,
           tc.transaction_category AS category,
           b.period,
           b.amount::text AS cap,
           (${netSpending("t")})::text AS actual
    FROM ${capsInForceOn(asOf)} b
    JOIN transaction_categories tc USING (transaction_category_id)
    LEFT JOIN transactions t
      ON t.transaction_category_id = b.transaction_category_id
     AND t.transaction_type_id IN (${EXPENSE_TYPE.id}, ${REFUND_TYPE.id})
     AND ${inBudgetWindow("t", "b", asOf, before)}
    WHERE b.amount IS NOT NULL
    GROUP BY b.transaction_category_id, tc.transaction_category, b.period, b.amount
  `);

  return result.rows.map((r) => ({
    transactionCategoryId: r.transaction_category_id,
    category: r.category,
    period: r.period,
    cap: Number(r.cap),
    actual: Number(r.actual),
  }));
}

/**
 * The Budget tab's spending figures: each budget in force today
 * (CURRENT_DATE), or in `month` (`YYYY-MM`) when given. The page passes the
 * month `getBudgetMonth()` read, so the card's labels and figures can't fall
 * either side of a month's turn. Its first day stands for the whole month: a
 * cap always starts on a month's first day (`budget_caps_starts_on_month`), so
 * the caps in force and the periods are the same on every day of it. This is
 * the current month's query: for an earlier month,
 * `getBudgetProgressThrough()`.
 */
export function getBudgetProgress(month?: string): Promise<BudgetProgress[]> {
  return budgetProgressOn(
    month === undefined ? sql`CURRENT_DATE` : sql`to_date(${month}, 'YYYY-MM')`
  );
}

/**
 * How an earlier month (`YYYY-MM`) stood at its end (Issue #544): each budget
 * in force in it, with a monthly budget's spending in the month and a yearly
 * one's from January 1 through the month's last day. A cap added, edited or
 * stopped later doesn't change it, and a yearly cap set later in the year
 * isn't in it. The month's first day stands for its caps, as in
 * `getBudgetProgress()`; the next month's first day ends the windows.
 */
export function getBudgetProgressThrough(month: string): Promise<BudgetProgress[]> {
  return budgetProgressOn(
    sql`to_date(${month}, 'YYYY-MM')`,
    sql`to_date(${month}, 'YYYY-MM') + interval '1 month'`
  );
}

/** One budget in one month of a span (Issue #560). */
export interface BudgetMonthFigures extends BudgetProgress {
  /** `YYYY-MM`. */
  month: string;
}

interface BudgetMonthFiguresRow extends BudgetProgressRow {
  month: string;
}

/**
 * Every budget in every month from `from` to `to` (`YYYY-MM`, both included),
 * for the chart of a budget month by month (Issue #560): one row per month and
 * category with a budget in force in it, by month and then category name. Each
 * month reads as `getBudgetProgressThrough()` gives it, on the cap in force
 * then: a monthly budget's spending in the month, and a yearly one's from
 * January 1 through the month's last day. A month in which a category had no
 * budget has no row for it.
 *
 * One query for every category, so what the category picker lists and what the
 * chart draws can't disagree. The months are a series of `timestamp`s: on bare
 * `date`s, `generate_series` takes the `timestamptz` overload, and in a session
 * TimeZone whose clocks skip midnight on the first of a month, the series drops
 * its last month. The caller checks `from` and `to`; out of order, they give no
 * rows. `executor` lets a test read it inside a transaction.
 */
export async function getBudgetMonths(
  from: string,
  to: string,
  executor: Pick<typeof db, "execute"> = db
): Promise<BudgetMonthFigures[]> {
  const first = sql`m.first`;
  const result = await executor.execute<BudgetMonthFiguresRow>(sql`
    SELECT to_char(m.first, 'YYYY-MM') AS month,
           b.transaction_category_id,
           tc.transaction_category AS category,
           b.period,
           b.amount::text AS cap,
           s.actual::text AS actual
    FROM generate_series(to_date(${from}, 'YYYY-MM')::timestamp,
                         to_date(${to}, 'YYYY-MM')::timestamp,
                         interval '1 month') AS m(first)
    CROSS JOIN LATERAL ${capsInForceOn(first)} b
    JOIN transaction_categories tc USING (transaction_category_id)
    CROSS JOIN LATERAL (
      SELECT ${netSpending("t")} AS actual
      FROM transactions t
      WHERE t.transaction_category_id = b.transaction_category_id
        AND t.transaction_type_id IN (${EXPENSE_TYPE.id}, ${REFUND_TYPE.id})
        AND ${inBudgetWindow("t", "b", first, sql`m.first + interval '1 month'`)}
    ) s
    WHERE b.amount IS NOT NULL
    ORDER BY m.first, tc.transaction_category, b.transaction_category_id
  `);

  return result.rows.map((r) => ({
    month: r.month,
    transactionCategoryId: r.transaction_category_id,
    category: r.category,
    period: r.period,
    cap: Number(r.cap),
    actual: Number(r.actual),
  }));
}

/** The monthly total in force and the month's spending against it (Issue #555). */
export interface BudgetTotalProgress {
  total: number;
  /** Expense minus Refund, as magnitudes, in every category; negative when refunds exceed spending. */
  actual: number;
}

interface BudgetTotalProgressRow {
  [key: string]: unknown;
  total: string;
  actual: string;
}

/**
 * The monthly total in force on `asOf` (`totalInForceOn()`), and what was spent
 * in the calendar month holding that date (`netSpending()`) in every category,
 * those with no budget included; `null` with no total in force (never set, or
 * stopped). The whole month counts, so a transaction dated after `asOf` in it
 * does too. The window is the month's, never the total's `starts_on`: a total
 * carried forward from an earlier month judges each month on its own.
 *
 * `asOf` may be any date expression, cast whole as `budgetProgressOn()` casts
 * it, and the window truncates a `timestamp` for the same reason: on a bare
 * `date`, `date_trunc` takes the `timestamptz` overload and the session
 * TimeZone. It reads `transactions`, not the view (Issue #146), and the date
 * range lets `idx_transactions_date` serve it; the type filter only narrows
 * the rows, since `netSpending()` ignores other types anyway.
 */
export async function budgetTotalProgressOn(asOf: SQL): Promise<BudgetTotalProgress | null> {
  const result = await db.execute<BudgetTotalProgressRow>(sql`
    SELECT tot.amount::text AS total,
           (SELECT ${netSpending("t")}
            FROM transactions t
            WHERE t.transaction_type_id IN (${EXPENSE_TYPE.id}, ${REFUND_TYPE.id})
              AND t.transaction_date >= date_trunc('month', (${asOf})::date::timestamp)::date
              AND t.transaction_date <  (date_trunc('month', (${asOf})::date::timestamp)
                                         + interval '1 month')::date
           )::text AS actual
    FROM ${totalInForceOn(asOf)} tot
    WHERE tot.amount IS NOT NULL
  `);
  const row = result.rows[0];
  return row === undefined ? null : { total: Number(row.total), actual: Number(row.actual) };
}

/**
 * The monthly total in force in `month` (`YYYY-MM`) and that month's spending
 * against it (Issue #555), for the current month and an earlier one alike: a
 * monthly window ends with its month either way, and a total changed or
 * stopped later doesn't change it. The month's first day stands for it, since
 * a total always starts on one (`budget_totals_starts_on_month`). The page
 * passes the month `getBudgetMonth()` read, as it does to the category reads.
 */
export function getBudgetTotalProgress(month: string): Promise<BudgetTotalProgress | null> {
  return budgetTotalProgressOn(sql`to_date(${month}, 'YYYY-MM')`);
}

/** The months (`YYYY-MM`) of the earliest budget changes (Issue #555). */
export interface EarliestBudgetMonths {
  /** The earliest change to a category budget or the total; `null` with neither. */
  any: string | null;
  /** The earliest change to a category budget; `null` when none has ever been set. */
  categories: string | null;
}

/**
 * The months of the earliest budget changes, a stop included (Issues #544,
 * #555), in one query: `any` is the furthest back the Budget tab can page,
 * the earlier of a category budget's and the total's first change (`LEAST`
 * skips a `NULL`); `categories` is a category budget's alone, the earliest
 * month the month-by-month chart can start at (Issue #560), and which Current
 * budgets reads to say earlier months keep the budgets they had. They read the
 * history's extent, not budgets or the total in force, so this is the one read
 * of `budget_caps` and `budget_totals` that goes through neither
 * `capsInForceOn()` nor `totalInForceOn()`. `executor` lets a test read it
 * inside a transaction.
 */
export async function getEarliestBudgetMonths(
  executor: Pick<typeof db, "execute"> = db
): Promise<EarliestBudgetMonths> {
  const result = await executor.execute<{ any: string | null; categories: string | null }>(sql`
    SELECT to_char(LEAST(c.first, t.first), 'YYYY-MM') AS any,
           to_char(c.first, 'YYYY-MM') AS categories
    FROM (SELECT min(starts_on) AS first FROM budget_caps) c,
         (SELECT min(starts_on) AS first FROM budget_totals) t
  `);
  return result.rows[0];
}
