CREATE TABLE "budget_totals" (
	"budget_total_id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "budget_totals_budget_total_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"starts_on" date NOT NULL,
	"amount" numeric(15, 2),
	CONSTRAINT "budget_totals_starts_on_key" UNIQUE("starts_on"),
	CONSTRAINT "budget_totals_starts_on_month" CHECK (starts_on = date_trunc('month', starts_on::timestamp)::date),
	CONSTRAINT "budget_totals_amount_positive" CHECK (amount > 0)
);
--> statement-breakpoint
-- ==============================================
-- Hand-authored (Issue #554). Everything below this line is not generated:
-- drizzle-kit does not model triggers or comments (docs/schema-changes.md
-- step 4), and the drift gate cannot see it, so the audit trigger is proven by
-- tests/integration/actions/audit.test.ts instead.
--
-- budget_totals keeps each change to the monthly total, the amount available
-- to budget each month, with the month it starts (ADR 0009): an amount, or
-- none, which stops the total. The total in force on a date is the latest
-- change on or before it, read through totalInForceOn() in
-- lib/queries/budgets.ts. Earlier months keep the total they had, because the
-- app only ever writes the current month's row, as it does for budget_caps
-- (ADR 0008).
--
-- Grants: finance_app is covered by the default privileges, finance_bi is
-- granted in init-db/roles/02-grants.sql, and finance_importer gets nothing.
--
-- Backward-compatible: a new table the previous app version never reads.
-- Rolled back, the total is neither shown nor enforced, and the table stays.
-- Category budgets saved while rolled back aren't checked against it, so
-- they can add up to more than the total after upgrading again. ADR 0009 says
-- how the budget checks keep that state recoverable.
-- ==============================================
CREATE TRIGGER audit_budget_totals
    AFTER INSERT OR UPDATE OR DELETE ON "budget_totals"
    FOR EACH ROW EXECUTE FUNCTION audit_row_change('budget_total_id');--> statement-breakpoint
COMMENT ON TABLE "budget_totals" IS 'One row per change to the monthly total that category budgets must fit inside (Issue #554, ADR 0009): an amount, or none to stop it, from starts_on on. The total in force on a date is the latest change on or before it. See docs/database.md.';--> statement-breakpoint
COMMENT ON COLUMN "budget_totals"."starts_on" IS 'The first of the month the change applies from. The app writes only the current month''s row, so earlier months keep the total they had.';
