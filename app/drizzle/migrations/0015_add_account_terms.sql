CREATE TABLE "account_terms" (
	"account_term_id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "account_terms_account_term_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"account_id" integer NOT NULL,
	"effective_on" date NOT NULL,
	"apr" numeric(6, 3),
	"credit_limit" numeric(15, 2),
	CONSTRAINT "account_terms_account_effective_on_key" UNIQUE("account_id","effective_on"),
	CONSTRAINT "account_terms_apr_range" CHECK (apr >= 0 AND apr <= 100),
	CONSTRAINT "account_terms_credit_limit_positive" CHECK (credit_limit > 0)
);
--> statement-breakpoint
ALTER TABLE "account_terms" ADD CONSTRAINT "account_terms_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
-- ==============================================
-- Hand-authored (Issue #597). Everything below this line is not generated:
-- drizzle-kit does not model triggers or comments (docs/schema-changes.md
-- step 4), and the drift gate cannot see it, so the audit trigger is proven by
-- tests/integration/actions/audit.test.ts instead.
--
-- account_terms keeps each change to a liability account's APR and credit
-- limit with the date it took effect (ADR 0011): either value, both, or
-- neither, where a NULL means "not set" from that date. The terms in force on
-- a date are the account's latest change on or before it, read through
-- termsInForceOn() in lib/queries/liability-terms.ts. A change may be
-- backdated, from old statements, but never future-dated.
--
-- The foreign key is CASCADE: an account can be deleted only while no
-- transaction uses it, so its terms judged nothing. The trigger records each
-- row the cascade deletes.
--
-- Grants: finance_app is covered by the default privileges, finance_bi is
-- granted in init-db/roles/02-grants.sql, and finance_importer gets nothing.
--
-- Backward-compatible: a new table the previous app version never reads.
-- Rolled back, the terms are simply not shown, and the table stays, with any
-- terms entered, for the next upgrade.
-- ==============================================
CREATE TRIGGER audit_account_terms
    AFTER INSERT OR UPDATE OR DELETE ON "account_terms"
    FOR EACH ROW EXECUTE FUNCTION audit_row_change('account_term_id');--> statement-breakpoint
COMMENT ON TABLE "account_terms" IS 'One row per change to a liability account''s APR and credit limit (Issue #597, ADR 0011), from effective_on on; a NULL value means not set from that date. The terms in force on a date are the latest change on or before it. See docs/database.md.';--> statement-breakpoint
COMMENT ON COLUMN "account_terms"."effective_on" IS 'The date the change took effect. The app keeps it from the account''s opened_date, when set, through its closed_date or today, whichever is earlier: backdated from old statements, never future-dated. The column itself doesn''t check it.';
