ALTER TABLE "accounts" ADD COLUMN "original_principal" numeric(15, 2);--> statement-breakpoint
ALTER TABLE "accounts" ADD COLUMN "maturity_date" date;--> statement-breakpoint
ALTER TABLE "accounts" ADD CONSTRAINT "accounts_original_principal_positive" CHECK (original_principal > 0);--> statement-breakpoint
ALTER TABLE "accounts" ADD CONSTRAINT "accounts_maturity_after_opened" CHECK (maturity_date > opened_date);