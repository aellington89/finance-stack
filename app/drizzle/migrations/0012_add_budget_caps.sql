CREATE TABLE "budget_caps" (
	"budget_cap_id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "budget_caps_budget_cap_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"transaction_category_id" integer NOT NULL,
	"starts_on" date NOT NULL,
	"period" text,
	"amount" numeric(15, 2),
	CONSTRAINT "budget_caps_category_starts_on_key" UNIQUE("transaction_category_id","starts_on"),
	CONSTRAINT "budget_caps_starts_on_month" CHECK (starts_on = date_trunc('month', starts_on::timestamp)::date),
	CONSTRAINT "budget_caps_stop_pair" CHECK ((period IS NULL) = (amount IS NULL)),
	CONSTRAINT "budget_caps_period_check" CHECK (period = ANY (ARRAY['month'::text, 'year'::text])),
	CONSTRAINT "budget_caps_amount_positive" CHECK (amount > 0)
);
--> statement-breakpoint
ALTER TABLE "budget_caps" ADD CONSTRAINT "budget_caps_transaction_category_id_fkey" FOREIGN KEY ("transaction_category_id") REFERENCES "public"."transaction_categories"("transaction_category_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
-- ==============================================
-- Hand-authored (Issue #542). Everything below this line is not generated:
-- drizzle-kit does not model triggers or comments (docs/schema-changes.md
-- step 4), and the drift gate cannot see it, so the audit trigger is proven by
-- tests/integration/actions/audit.test.ts instead.
--
-- budget_caps keeps each change to a category's budget with the month it
-- starts (ADR 0008): a period and an amount, or neither, which stops the
-- budget. The cap in force on a date is the latest change on or before it,
-- read through capsInForceOn() in lib/queries/budgets.ts. Earlier months keep
-- the cap they had, because the app only ever writes the current month's row.
--
-- The foreign key is CASCADE, not the RESTRICT recurring_transactions uses: a
-- stopped budget's history must not block deleting its category forever. The
-- budget actions (Issue #542, part 2) also make the app refuse to delete a
-- category while a budget is in force. The trigger records each row the
-- cascade deletes.
--
-- Grants: finance_app is covered by the default privileges, finance_bi is
-- granted in init-db/roles/02-grants.sql, and finance_importer gets nothing.
--
-- Backward-compatible: a new table the previous app version never reads.
-- Rolled back, budgets are simply not shown, and the table stays. The previous
-- version has no budget guard on the category delete, so a category deleted
-- while rolled back takes its budget, in force or not, and its history with it.
-- ==============================================
CREATE TRIGGER audit_budget_caps
    AFTER INSERT OR UPDATE OR DELETE ON "budget_caps"
    FOR EACH ROW EXECUTE FUNCTION audit_row_change('budget_cap_id');--> statement-breakpoint
COMMENT ON TABLE "budget_caps" IS 'One row per change to a category''s budget (Issue #542, ADR 0008): a period and amount, or neither to stop it, from starts_on on. The cap in force on a date is the latest change on or before it. See docs/database.md.';--> statement-breakpoint
COMMENT ON COLUMN "budget_caps"."starts_on" IS 'The first of the month the change applies from. The app writes only the current month''s row, so earlier months keep the cap they had.';
