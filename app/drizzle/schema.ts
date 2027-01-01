import { pgTable, index, uniqueIndex, unique, foreignKey, char, serial, text, date, integer, bigint, boolean, jsonb, numeric, check, primaryKey, pgView, uuid, timestamp } from "drizzle-orm/pg-core"
import { sql } from "drizzle-orm"



export const transactions = pgTable("transactions", {
	transactionId: serial("transaction_id").primaryKey().notNull(),
	transactionDescription: text("transaction_description").notNull(),
	transactionDate: date("transaction_date").notNull(),
	accountId: integer("account_id").notNull(),
	amount: numeric({ precision: 15, scale:  2 }).notNull(),
	relatedAccountId: integer("related_account_id"),
	transactionTypeId: integer("transaction_type_id").notNull(),
	transactionCategoryId: integer("transaction_category_id").notNull(),
	// The row this one was copied from by duplicateTransaction() (Issue #241).
	// Deliberately no foreign key — see the COMMENT ON COLUMN in migration 0008.
	duplicatedFromTransactionId: integer("duplicated_from_transaction_id"),
	// The recurring template that created this row, and the scheduled date it
	// was created for (Issue #135). Both NULL on every row a person entered.
	// The pair is the idempotency key: the UNIQUE below is what makes "each
	// occurrence exactly once" true however many runners race. The occurrence
	// date is kept apart from transaction_date so that editing a created row
	// (rent that cleared on the 2nd) does not move its key. No foreign key, for
	// the reason duplicated_from_transaction_id has none — see migration 0011.
	recurringTransactionId: integer("recurring_transaction_id"),
	recurringOccurrenceDate: date("recurring_occurrence_date"),
}, (table) => [
	index("idx_transactions_account_date").using("btree", table.accountId.asc().nullsLast().op("int4_ops"), table.transactionDate.asc().nullsLast().op("date_ops")),
	index("idx_transactions_category").using("btree", table.transactionCategoryId.asc().nullsLast().op("int4_ops")),
	index("idx_transactions_date").using("btree", table.transactionDate.asc().nullsLast().op("date_ops")),
	index("idx_transactions_related_account_id").using("btree", table.relatedAccountId.asc().nullsLast().op("int4_ops")).where(sql`"related_account_id" IS NOT NULL`),
	index("idx_transactions_type").using("btree", table.transactionTypeId.asc().nullsLast().op("int4_ops")),
	foreignKey({
			columns: [table.accountId],
			foreignColumns: [accounts.accountId],
			name: "transactions_account_id_fkey"
		}),
	foreignKey({
			columns: [table.relatedAccountId],
			foreignColumns: [accounts.accountId],
			name: "transactions_related_account_id_fkey"
		}),
	foreignKey({
			columns: [table.transactionCategoryId],
			foreignColumns: [transactionCategories.transactionCategoryId],
			name: "transactions_transaction_category_id_fkey"
		}),
	foreignKey({
			columns: [table.transactionTypeId],
			foreignColumns: [transactionTypes.transactionTypeId],
			name: "transactions_transaction_type_id_fkey"
		}),
	check("transactions_transaction_description_not_blank", sql`transaction_description <> ''`),
	// A plain UNIQUE rather than a partial index: NULLs are distinct by default,
	// so the hand-entered rows (both columns NULL) never conflict, and
	// ON CONFLICT (recurring_transaction_id, recurring_occurrence_date) infers it
	// with no WHERE clause to get wrong.
	unique("transactions_recurring_occurrence_key").on(table.recurringTransactionId, table.recurringOccurrenceDate),
	// Both or neither, written as an equality between two booleans like
	// import_log_error_text_check.
	check("transactions_recurring_link_pair", sql`(recurring_transaction_id IS NULL) = (recurring_occurrence_date IS NULL)`),
]);

export const accountTypes = pgTable("account_types", {
	accountTypeId: integer("account_type_id").primaryKey().generatedAlwaysAsIdentity({ name: "account_types_account_type_id_seq", startWith: 1, increment: 1, minValue: 1, maxValue: 2147483647, cache: 1 }),
	accountType: text("account_type").notNull(),
	accountTypeCategoryId: integer("account_type_category_id").notNull(),
	liquidityClass: text("liquidity_class"),
}, (table) => [
	foreignKey({
			columns: [table.accountTypeCategoryId],
			foreignColumns: [accountTypeCategories.accountTypeCategoryId],
			name: "account_types_account_type_category_id_fkey"
		}),
	check("account_types_liquidity_class_check", sql`liquidity_class = ANY (ARRAY['liquid'::text, 'semi_liquid'::text, 'illiquid'::text, 'restricted'::text])`),
]);

export const accounts = pgTable("accounts", {
	accountId: serial("account_id").primaryKey().notNull(),
	accountName: text("account_name").notNull(),
	accountTypeId: integer("account_type_id").notNull(),
	accountIdentifier: text("account_identifier"),
	closedDate: date("closed_date"),
	openedDate: date("opened_date"),
	liquidityClass: text("liquidity_class"),
	// A loan's fixed terms (Issue #600, ADR 0011), on liability accounts only. The
	// actions see to that: a CHECK can't read the account's type.
	originalPrincipal: numeric("original_principal", { precision: 15, scale: 2 }),
	maturityDate: date("maturity_date"),
}, (table) => [
	foreignKey({
			columns: [table.accountTypeId],
			foreignColumns: [accountTypes.accountTypeId],
			name: "accounts_account_type_id_fkey"
		}),
	check("accounts_liquidity_class_check", sql`liquidity_class = ANY (ARRAY['liquid'::text, 'semi_liquid'::text, 'illiquid'::text, 'restricted'::text])`),
	check("accounts_account_name_not_blank", sql`account_name <> ''`),
	// A NULL on either side passes both. The form refuses these first, with messages.
	check("accounts_original_principal_positive", sql`original_principal > 0`),
	check("accounts_maturity_after_opened", sql`maturity_date > opened_date`),
]);

export const accountTypeCategories = pgTable("account_type_categories", {
	accountTypeCategoryId: integer("account_type_category_id").primaryKey().generatedAlwaysAsIdentity({ name: "account_type_categories_account_type_category_id_seq", startWith: 1, increment: 1, minValue: 1, maxValue: 2147483647, cache: 1 }),
	accountTypeCategory: text("account_type_category").notNull(),
});

export const transactionCategories = pgTable("transaction_categories", {
	transactionCategoryId: integer("transaction_category_id").primaryKey().generatedAlwaysAsIdentity({ name: "transaction_type_categories_transaction_type_category_id_seq", startWith: 1, increment: 1, minValue: 1, maxValue: 2147483647, cache: 1 }),
	transactionCategory: text("transaction_category").notNull(),
	// What this category means to the reporting layer (issue #111). NULL for
	// most rows — a category only carries a role when the user opts it into an
	// aggregate. Same shape as account_types.liquidity_class below: nullable
	// text with a CHECK, which leaves `= ANY (ARRAY[...])` NULL-permissive on
	// its own.
	//
	// The value set is spelled out here rather than built from
	// lib/constants/reporting-roles.ts because interpolating it would need
	// sql.raw, which eslint.config.mjs bans repo-wide. `npm run
	// check:seed-references` proves this list and REPORTING_ROLE_KEYS equal in
	// both directions instead, so the duplication cannot drift.
	reportingRole: text("reporting_role"),
}, () => [
	check("transaction_categories_reporting_role_check", sql`reporting_role = ANY (ARRAY['debt_principle_paid'::text, 'debt_interest_paid'::text, 'debt_interest_accrued'::text, 'debt_cash_paydown'::text])`),
]);

export const transactionTypes = pgTable("transaction_types", {
	transactionTypeId: integer("transaction_type_id").primaryKey().generatedAlwaysAsIdentity({ name: "transaction_types_transaction_type_id_seq", startWith: 1, increment: 1, minValue: 1, maxValue: 2147483647, cache: 1 }),
	transactionType: text("transaction_type").notNull(),
});

export const users = pgTable("users", {
	userId: uuid("user_id").defaultRandom().primaryKey().notNull(),
	username: text().unique().notNull(),
	passwordHash: text("password_hash").notNull(),
	role: text().default('admin').notNull(),
	createdAt: timestamp("created_at", { mode: 'string' }).defaultNow().notNull(),
}, () => [
	check("users_username_not_blank", sql`username <> ''`),
	// The role vocabulary from lib/auth/roles.ts (issue #87). Spelled out here
	// rather than interpolated for the same reason as the reporting_role check
	// above: sql.raw is banned repo-wide.
	check("users_role_valid", sql`role = ANY (ARRAY['admin'::text, 'user'::text])`),
]);

// Written only by the audit_row_change() trigger installed in migration
// 0004_add_audit_log.sql — never by the application. finance_app holds SELECT
// and nothing else (init-db/roles/02-grants.sql), which is what stops a
// compromised app from forging entries or erasing its own tracks. See
// docs/audit-log.md before changing anything here (issue #180).
export const auditLog = pgTable("audit_log", {
	auditId: bigint("audit_id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
	occurredAt: timestamp("occurred_at", { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	// No FK to users: the log has to survive the deletion of the user it names,
	// and actor_label is the human-readable snapshot taken at write time.
	actorUserId: uuid("actor_user_id"),
	actorLabel: text("actor_label").notNull(),
	actorSource: text("actor_source").notNull(),
	action: text().notNull(),
	tableName: text("table_name").notNull(),
	rowPk: text("row_pk").notNull(),
	beforeData: jsonb("before_data"),
	afterData: jsonb("after_data"),
	changedColumns: text("changed_columns").array(),
}, (table) => [
	// Both are declared ascending even though every query here reads newest-first:
	// a btree serves ORDER BY ... DESC by scanning backwards, and on the composite
	// index the leading table_name/row_pk equality makes that scan a plain range
	// walk. Keeping them ASC avoids a schema.ts that claims a direction
	// drizzle-kit does not emit into the migration SQL.
	index("idx_audit_log_occurred_at").using("btree", table.occurredAt.asc().nullsLast().op("timestamptz_ops")),
	index("idx_audit_log_table_row").using("btree", table.tableName.asc().nullsLast().op("text_ops"), table.rowPk.asc().nullsLast().op("text_ops"), table.occurredAt.asc().nullsLast().op("timestamptz_ops")),
	check("audit_log_action_check", sql`action = ANY (ARRAY['INSERT'::text, 'UPDATE'::text, 'DELETE'::text])`),
	check("audit_log_actor_source_check", sql`actor_source = ANY (ARRAY['app'::text, 'database'::text])`),
]);

// One row per import *attempt* by importer/poll.py (issue #124). Append-only:
// finance_importer holds SELECT and INSERT and nothing else, so the same
// guarantee transactions has — a bad parser can add rows but never rewrite
// history — covers the record of what it did. Rows are never updated, so a
// file's history is the set of rows carrying its sha256, newest last.
//
// Two things this table does that are easy to undo by accident:
//
//   The partial unique index is the actual idempotency guarantee. poll.py also
//   SELECTs before inserting, but that is check-then-act and races with itself;
//   the index makes a second *successful* import of identical bytes impossible
//   regardless. It is deliberately partial — repeated failures of the same file
//   must be allowed to accumulate.
//
//   Quarantine is keyed on content, not on filename or path. A file that failed
//   is skipped while its bytes are unchanged, and editing it changes the hash so
//   it retries on the next poll with no manual un-quarantine step. This is why
//   there is no `imports/.failed/` directory: see docs/importer.md.
//
// No audit_row_change trigger, unlike the eight business tables — this is itself
// an append-only log, and a trigger would double-write on every poll.
export const importLog = pgTable("import_log", {
	importId: bigint("import_id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
	// The drop-folder subdirectory, which is also the parser name: 'paystubs'
	// resolves to parsers/paystubs.py. Hyphens are not converted here — this
	// records the directory as it appeared.
	importType: text("import_type").notNull(),
	// Basename only. The full path is a container path (/input/...), which is a
	// fact about the mount rather than about the file.
	fileName: text("file_name").notNull(),
	sha256: char({ length: 64 }).notNull(),
	status: text().notNull(),
	errorText: text("error_text"),
	// NULL unless the parser's process() returned a count. The contract is
	// `process(filepath, conn, lookup_maps) -> None`, and parsers/ is gitignored
	// and user-maintained, so the count is an optional return rather than a
	// breaking signature change.
	rowCount: integer("row_count"),
	importedAt: timestamp("imported_at", { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	uniqueIndex("idx_import_log_sha256_imported").using("btree", table.sha256.asc().nullsLast().op("bpchar_ops")).where(sql`status = 'imported'`),
	index("idx_import_log_sha256").using("btree", table.sha256.asc().nullsLast().op("bpchar_ops")),
	// Declared ascending for the reason given on idx_audit_log_occurred_at above:
	// a btree serves the newest-first read by scanning backwards.
	index("idx_import_log_imported_at").using("btree", table.importedAt.asc().nullsLast().op("timestamptz_ops")),
	check("import_log_status_check", sql`status = ANY (ARRAY['imported'::text, 'failed'::text])`),
	// error_text is present exactly when the attempt failed. Written as an
	// equality between two booleans so it rejects both halves: a failure with no
	// explanation, and a success carrying one.
	check("import_log_error_text_check", sql`(status = 'failed') = (error_text IS NOT NULL)`),
]);

export const accountBalanceHistory = pgTable("account_balance_history", {
	accountId: integer("account_id").notNull(),
	balanceDate: date("balance_date").notNull(),
	dailyBalance: numeric("daily_balance", { precision: 15, scale:  2 }).default('0').notNull(),
	cumulativeBalance: numeric("cumulative_balance", { precision: 15, scale:  2 }).default('0').notNull(),
}, (table) => [
	index("idx_abh_account_date").using("btree", table.accountId.asc().nullsLast().op("int4_ops"), table.balanceDate.desc().nullsFirst().op("date_ops")),
	index("idx_balance_history_date").using("btree", table.balanceDate.asc().nullsLast().op("date_ops")),
	foreignKey({
			columns: [table.accountId],
			foreignColumns: [accounts.accountId],
			name: "account_balance_history_account_id_fkey"
		}),
	primaryKey({ columns: [table.accountId, table.balanceDate], name: "account_balance_history_pkey"}),
]);

// One row per balance transfer (Issue #417): an annotation on the transfer's
// posting on the receiving card, not a second ledger. The row holds only what
// the ledger cannot know, which is the offer's end date and APR. The card,
// the amount, the source and the start date are read from the posting at query
// time, so correcting the posting corrects the transfer.
//
// A promo is active on the half-open interval [posting date, promo_end_date).
// Ask that through promoActiveOn() in lib/queries/_aggregates.ts rather than
// restating it. The one copy is debtByApr() in lib/metrics/debt-metrics.ts, for
// whether a promo has ended, on the as-of date or a later one.
//
// The two foreign keys differ on purpose. The posting is RESTRICT: without it
// the transfer has no card, amount or start date, and the hand-entered terms
// would go with it, so deleteTransaction() refuses and says to remove the
// transfer first. The fee is SET NULL: it is an ordinary expense, and deleting
// it only unlinks it. The UNIQUEs index both links, so the table needs no
// other index.
export const balanceTransfers = pgTable("balance_transfers", {
	balanceTransferId: integer("balance_transfer_id").primaryKey().generatedAlwaysAsIdentity(),
	transferTransactionId: integer("transfer_transaction_id").notNull(),
	feeTransactionId: integer("fee_transaction_id"),
	promoEndDate: date("promo_end_date").notNull(),
	promoApr: numeric("promo_apr", { precision: 6, scale: 3 }).default('0').notNull(),
}, (table) => [
	unique("balance_transfers_transfer_transaction_id_key").on(table.transferTransactionId),
	unique("balance_transfers_fee_transaction_id_key").on(table.feeTransactionId),
	foreignKey({
			columns: [table.transferTransactionId],
			foreignColumns: [transactions.transactionId],
			name: "balance_transfers_transfer_transaction_id_fkey"
		}).onDelete("restrict"),
	foreignKey({
			columns: [table.feeTransactionId],
			foreignColumns: [transactions.transactionId],
			name: "balance_transfers_fee_transaction_id_fkey"
		}).onDelete("set null"),
	check("balance_transfers_fee_not_transfer", sql`fee_transaction_id <> transfer_transaction_id`),
	check("balance_transfers_promo_apr_range", sql`promo_apr >= 0 AND promo_apr <= 100`),
]);

// One row per recurring transaction template (Issue #135): rent, pay, a
// subscription. The six transaction fields are copied onto each row it
// creates; the schedule says when.
//
// The schedule is anchored, never stepped. anchor_date is occurrence 0 and
// next_run_date is always occurrence k of it for some k ≥ 0, computed from the
// anchor by lib/recurring/schedule.ts. That is what lets a monthly template on
// the 31st go Jan 31 → Feb 28 → Mar 31 rather than drifting to the 28th. Editing
// the cadence, the interval or the next date starts a new schedule
// (anchor := next); editing anything else keeps it.
//
// Rows are created only once due (next_run_date <= CURRENT_DATE), by
// lib/recurring/materialize.ts — from the hourly scheduler, or from the save
// itself. Never ahead of time: rebuildAccountBalance() stops at CURRENT_DATE, so
// a future-dated row would not reach balances when its day came.
//
// Status is derived rather than stored, apart from the pause: "Ended" is
// next_run_date past end_date. The due index leaves both paused and ended rows
// out, so the scheduler never locks them.
//
// The four foreign keys are RESTRICT, not the default NO ACTION. RESTRICT is
// checked at once and can't be deferred, so a blocked delete fails with 23001
// (restrict_violation). A template must not outlive its account, category or type.
// deleteAccount() and the two category/type deletes refuse first with a
// message, and the key is the backstop for any other writer.
export const recurringTransactions = pgTable("recurring_transactions", {
	recurringTransactionId: integer("recurring_transaction_id").primaryKey().generatedAlwaysAsIdentity(),
	transactionDescription: text("transaction_description").notNull(),
	// Signed from the account's point of view, exactly as in transactions.
	amount: numeric({ precision: 15, scale: 2 }).notNull(),
	accountId: integer("account_id").notNull(),
	relatedAccountId: integer("related_account_id"),
	transactionTypeId: integer("transaction_type_id").notNull(),
	transactionCategoryId: integer("transaction_category_id").notNull(),
	cadence: text().notNull(),
	// "Every N" cadence units: 2 with weekly is biweekly pay, 3 with monthly is
	// a quarterly bill.
	intervalCount: integer("interval_count").default(1).notNull(),
	anchorDate: date("anchor_date").notNull(),
	nextRunDate: date("next_run_date").notNull(),
	// The last date an occurrence may fall on, inclusive. NULL means no end.
	endDate: date("end_date"),
	isActive: boolean("is_active").default(true).notNull(),
}, (table) => [
	foreignKey({
			columns: [table.accountId],
			foreignColumns: [accounts.accountId],
			name: "recurring_transactions_account_id_fkey"
		}).onDelete("restrict"),
	foreignKey({
			columns: [table.relatedAccountId],
			foreignColumns: [accounts.accountId],
			name: "recurring_transactions_related_account_id_fkey"
		}).onDelete("restrict"),
	foreignKey({
			columns: [table.transactionTypeId],
			foreignColumns: [transactionTypes.transactionTypeId],
			name: "recurring_transactions_transaction_type_id_fkey"
		}).onDelete("restrict"),
	foreignKey({
			columns: [table.transactionCategoryId],
			foreignColumns: [transactionCategories.transactionCategoryId],
			name: "recurring_transactions_transaction_category_id_fkey"
		}).onDelete("restrict"),
	// The due scan: active, not ended, ordered by date. Partial, so the index
	// holds only the templates the scheduler can act on.
	index("idx_recurring_transactions_due").using("btree", table.nextRunDate.asc().nullsLast().op("date_ops")).where(sql`is_active AND (end_date IS NULL OR next_run_date <= end_date)`),
	check("recurring_transactions_description_not_blank", sql`transaction_description <> ''`),
	// Spelled out rather than built from lib/recurring/schedule.ts CADENCES, for
	// the reason given on transaction_categories_reporting_role_check: sql.raw is
	// banned repo-wide. tests/unit/lib/recurring/schedule.test.ts pins the two
	// lists equal.
	check("recurring_transactions_cadence_check", sql`cadence = ANY (ARRAY['daily'::text, 'weekly'::text, 'monthly'::text, 'yearly'::text])`),
	check("recurring_transactions_interval_count_range", sql`interval_count >= 1 AND interval_count <= 99`),
	check("recurring_transactions_next_not_before_anchor", sql`next_run_date >= anchor_date`),
	check("recurring_transactions_end_not_before_anchor", sql`end_date IS NULL OR end_date >= anchor_date`),
	check("recurring_transactions_related_differs", sql`related_account_id IS NULL OR related_account_id <> account_id`),
]);

// One row per change to a category's budget (Issue #542, ADR 0008): the month
// the change starts, and either a period and a positive amount, or neither,
// which stops the budget from that month on. A row is a change, not a budget:
// a budget carries forward from its row until the category's next one.
//
// The cap in force on a date is the category's row with the latest starts_on
// on or before it; none, or a stop, means no budget. Ask that through
// capsInForceOn() in lib/queries/budgets.ts rather than restating it. A period
// is judged by the cap in force on its last day.
//
// The app writes only the current month's row (replacing an earlier change
// this month, or deleting it when the result equals last month's cap), so
// earlier months keep the cap they had. There is no budget id: a budget's
// identity is its category.
//
// The foreign key is CASCADE, unlike recurring_transactions' RESTRICT: a
// stopped budget's history must not block deleting its category forever.
// deleteTransactionCategory() refuses while a budget is in force, inside the
// delete's transaction (lib/actions/categories.ts). A category in use by any
// transaction can't be deleted at all, so the history it takes judged only $0
// months. The UNIQUE indexes the key, and a backward scan of it serves
// capsInForceOn()'s DISTINCT ON with no sort, so the table needs no other
// index.
export const budgetCaps = pgTable("budget_caps", {
	budgetCapId: integer("budget_cap_id").primaryKey().generatedAlwaysAsIdentity(),
	transactionCategoryId: integer("transaction_category_id").notNull(),
	// Always the first of a month.
	startsOn: date("starts_on").notNull(),
	// NULL together with amount: the budget stops from starts_on.
	period: text(),
	amount: numeric({ precision: 15, scale: 2 }),
}, (table) => [
	unique("budget_caps_category_starts_on_key").on(table.transactionCategoryId, table.startsOn),
	foreignKey({
			columns: [table.transactionCategoryId],
			foreignColumns: [transactionCategories.transactionCategoryId],
			name: "budget_caps_transaction_category_id_fkey"
		}).onDelete("cascade"),
	// Truncated as a timestamp, not the timestamptz a bare date would resolve
	// to, so the check doesn't depend on the session's TimeZone.
	check("budget_caps_starts_on_month", sql`starts_on = date_trunc('month', starts_on::timestamp)::date`),
	// Written as an equality between two booleans, like
	// import_log_error_text_check, so it rejects both halves.
	check("budget_caps_stop_pair", sql`(period IS NULL) = (amount IS NULL)`),
	// Spelled out, for the reason given on
	// transaction_categories_reporting_role_check: sql.raw is banned repo-wide.
	// tests/unit/validations/budget.test.ts pins it equal to BUDGET_PERIODS in
	// lib/validations/budget.ts.
	check("budget_caps_period_check", sql`period = ANY (ARRAY['month'::text, 'year'::text])`),
	check("budget_caps_amount_positive", sql`amount > 0`),
]);

// One row per change to the monthly total (Issue #554, ADR 0009): the amount
// available to budget each month, which category budgets must fit inside. It
// is kept as budget_caps keeps a cap (ADR 0008): the month a change starts,
// and an amount, or none, which stops the total from that month on. There is
// no period: the total is monthly.
//
// The total in force on a date is the row with the latest starts_on on or
// before it; none, or a stop, means no total. Ask that through
// totalInForceOn() in lib/queries/budgets.ts rather than restating it.
//
// The app writes only the current month's row, as for budget_caps, so earlier
// months keep the total they had. The UNIQUE indexes starts_on, and a backward
// scan of it serves totalInForceOn()'s ORDER BY … LIMIT 1, so the table needs
// no other index.
export const budgetTotals = pgTable("budget_totals", {
	budgetTotalId: integer("budget_total_id").primaryKey().generatedAlwaysAsIdentity(),
	// Always the first of a month.
	startsOn: date("starts_on").notNull(),
	// NULL: the total stops from starts_on.
	amount: numeric({ precision: 15, scale: 2 }),
}, (table) => [
	unique("budget_totals_starts_on_key").on(table.startsOn),
	// The same expression as budget_caps_starts_on_month, for the same reason.
	check("budget_totals_starts_on_month", sql`starts_on = date_trunc('month', starts_on::timestamp)::date`),
	check("budget_totals_amount_positive", sql`amount > 0`),
]);

// One row per change to a liability account's terms (Issue #597, ADR 0011):
// the date the change took effect, and the whole set of changing terms in
// force from that date. A row is a change, not the terms: a change to one
// value restates the others, so the form prefills them.
//
// The terms in force on a date are the account's row with the latest
// effective_on on or before it; no row means no terms, and a NULL value means
// that term is not set from that date. Ask that through termsInForceOn() in
// lib/queries/liability-terms.ts rather than restating it. The one copy is
// changeInForceOn() in components/accounts/liability-terms-view.ts, only for
// the change form's prefill.
//
// A change may be backdated, from the account's opened_date through its
// closed_date or CURRENT_DATE, whichever is earlier, but never future-dated.
// The table checks none of that, nor that the account is a liability: the
// save action does, under the account's lock. updateAccount guards a change to
// the account's type or dates, and updateAccountType one to the type's category.
//
// The foreign key is CASCADE: an account can be deleted only while no
// transaction uses it, so its terms judged nothing. The UNIQUE indexes the
// key, and a backward scan of it serves termsInForceOn()'s DISTINCT ON with no
// sort, so the table needs no other index. minimum_payment arrives with #601.
export const accountTerms = pgTable("account_terms", {
	accountTermId: integer("account_term_id").primaryKey().generatedAlwaysAsIdentity(),
	accountId: integer("account_id").notNull(),
	effectiveOn: date("effective_on").notNull(),
	// NULL: not set from effective_on. Both may be NULL; the actions decide when.
	apr: numeric({ precision: 6, scale: 3 }),
	creditLimit: numeric("credit_limit", { precision: 15, scale: 2 }),
}, (table) => [
	unique("account_terms_account_effective_on_key").on(table.accountId, table.effectiveOn),
	foreignKey({
			columns: [table.accountId],
			foreignColumns: [accounts.accountId],
			name: "account_terms_account_id_fkey"
		}).onDelete("cascade"),
	// The same range as balance_transfers_promo_apr_range.
	check("account_terms_apr_range", sql`apr >= 0 AND apr <= 100`),
	check("account_terms_credit_limit_positive", sql`credit_limit > 0`),
]);
export const vTransactionsFull = pgView("v_transactions_full", {	transactionId: integer("transaction_id"),
	transactionDescription: text("transaction_description"),
	transactionDate: date("transaction_date"),
	amount: numeric({ precision: 15, scale:  2 }),
	accountId: integer("account_id"),
	relatedAccountId: integer("related_account_id"),
	accountName: text("account_name"),
	accountTypeId: integer("account_type_id"),
	accountType: text("account_type"),
	accountTypeCategory: text("account_type_category"),
	relatedAccountName: text("related_account_name"),
	transactionTypeId: integer("transaction_type_id"),
	transactionType: text("transaction_type"),
	transactionCategoryId: integer("transaction_category_id"),
	transactionCategory: text("transaction_category"),
}).as(sql`SELECT t.transaction_id, t.transaction_description, t.transaction_date, t.amount, t.account_id, t.related_account_id, a.account_name, a.account_type_id, at.account_type, atc.account_type_category, ra.account_name AS related_account_name, tt.transaction_type_id, tt.transaction_type, tc.transaction_category_id, tc.transaction_category FROM transactions t JOIN accounts a USING (account_id) JOIN account_types at USING (account_type_id) JOIN account_type_categories atc USING (account_type_category_id) LEFT JOIN accounts ra ON t.related_account_id = ra.account_id JOIN transaction_types tt USING (transaction_type_id) JOIN transaction_categories tc USING (transaction_category_id)`);

export const vAccountBalancesCurrent = pgView("v_account_balances_current", {	accountId: integer("account_id"),
	accountName: text("account_name"),
	accountType: text("account_type"),
	accountTypeCategory: text("account_type_category"),
	accountTypeCategoryId: integer("account_type_category_id"),
	currentBalance: numeric("current_balance", { precision: 15, scale:  2 }),
	balanceDate: date("balance_date"),
}).as(sql`SELECT a.account_id, a.account_name, at.account_type, atc.account_type_category, atc.account_type_category_id, abh.cumulative_balance AS current_balance, abh.balance_date FROM accounts a JOIN account_types at USING (account_type_id) JOIN account_type_categories atc USING (account_type_category_id) JOIN LATERAL ( SELECT h.cumulative_balance, h.balance_date FROM account_balance_history h WHERE h.account_id = a.account_id ORDER BY h.balance_date DESC LIMIT 1) abh ON true`);

export const vDailyTotals = pgView("v_daily_totals", {	transactionDate: date("transaction_date"),
	transactionType: text("transaction_type"),
	dailyTotal: numeric("daily_total"),
}).as(sql`SELECT t.transaction_date, tt.transaction_type, sum(t.amount) AS daily_total FROM transactions t JOIN transaction_types tt USING (transaction_type_id) GROUP BY t.transaction_date, tt.transaction_type`);

// The read surface for the audit log. Like the three views above it is created
// without security_invoker, so it runs with the view owner's rights — which is
// how finance_metabase reads it while holding no privilege on audit_log itself.
export const vAuditLog = pgView("v_audit_log", {	auditId: bigint("audit_id", { mode: "number" }),
	occurredAt: timestamp("occurred_at", { withTimezone: true, mode: 'string' }),
	actorUserId: uuid("actor_user_id"),
	actorLabel: text("actor_label"),
	actorSource: text("actor_source"),
	action: text(),
	tableName: text("table_name"),
	rowPk: text("row_pk"),
	changedColumns: text("changed_columns").array(),
	beforeData: jsonb("before_data"),
	afterData: jsonb("after_data"),
}).as(sql`SELECT audit_id, occurred_at, actor_user_id, actor_label, actor_source, action, table_name, row_pk, changed_columns, before_data, after_data FROM audit_log`);

// Which accounts count toward a balance total on which day, and what they add
// up to (Issue #711, ADR 0012). An account counts from its opened_date through
// the day before its closed_date, and stored rows outside those dates are left
// out. Its rows start at its first stored balance, which can be later than its
// opened_date. The category ids are reference-ids.ts's, and
// daily-balance-views.test.ts fails if they part.
//
// The series counts integers: a series of dates is one of timestamptz, which
// depends on the session's time zone. LEAST skips a NULL closed_date, and stops
// an account closed long ago from generating rows the WHERE then drops.
export const vAccountBalancesDaily = pgView("v_account_balances_daily", {	balanceDate: date("balance_date"),
	accountId: integer("account_id"),
	accountName: text("account_name"),
	accountTypeId: integer("account_type_id"),
	accountType: text("account_type"),
	accountTypeCategoryId: integer("account_type_category_id"),
	accountTypeCategory: text("account_type_category"),
	liquidityClass: text("liquidity_class"),
	balance: numeric({ precision: 15, scale:  2 }),
	isAsset: boolean("is_asset"),
	isLiability: boolean("is_liability"),
	inNetWorth: boolean("in_net_worth"),
}).as(sql`
SELECT b.balance_date, a.account_id, a.account_name, at.account_type_id, at.account_type,
       atc.account_type_category_id, atc.account_type_category,
       COALESCE(a.liquidity_class, at.liquidity_class) AS liquidity_class, b.balance,
       atc.account_type_category_id IN (1, 2, 3, 4) AS is_asset,
       atc.account_type_category_id IN (5, 6) AS is_liability,
       atc.account_type_category_id <> 2 AS in_net_worth
FROM (
  SELECT h.account_id, h.balance_date, h.cumulative_balance AS balance
  FROM account_balance_history h
  UNION ALL
  -- The days since the last stored row, at its balance.
  SELECT o.account_id, l.balance_date + n.day, l.cumulative_balance
  FROM accounts o
  JOIN LATERAL (
    SELECT h.balance_date, h.cumulative_balance FROM account_balance_history h
    WHERE h.account_id = o.account_id ORDER BY h.balance_date DESC LIMIT 1
  ) l ON true
  CROSS JOIN LATERAL
    generate_series(1, LEAST(CURRENT_DATE, o.closed_date - 1) - l.balance_date) n(day)
) b
JOIN accounts a USING (account_id)
JOIN account_types at USING (account_type_id)
JOIN account_type_categories atc USING (account_type_category_id)
WHERE (a.opened_date IS NULL OR a.opened_date <= b.balance_date)
  AND (a.closed_date IS NULL OR a.closed_date > b.balance_date)
`);

export const vNetWorthDaily = pgView("v_net_worth_daily", {	balanceDate: date("balance_date"),
	totalAssets: numeric("total_assets"),
	totalLiabilities: numeric("total_liabilities"),
	netWorth: numeric("net_worth"),
}).as(sql`
SELECT balance_date,
       COALESCE(sum(balance) FILTER (WHERE is_asset), 0) AS total_assets,
       COALESCE(sum(balance) FILTER (WHERE is_liability), 0) AS total_liabilities,
       COALESCE(sum(balance) FILTER (WHERE in_net_worth), 0) AS net_worth
FROM v_account_balances_daily
GROUP BY balance_date
`);
