SET LOCAL lock_timeout = '5s';
CREATE TYPE "public"."invoice_payment_status" AS ENUM('UNPAID', 'PAID');--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN "issue_date" date;--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN "due_date" date;--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN "payment_terms_days" integer;--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN "payment_status" "invoice_payment_status" DEFAULT 'UNPAID' NOT NULL;--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN "paid_on" date;--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_payment_terms_days_check" CHECK ("invoices"."payment_terms_days" >= 0 AND "invoices"."payment_terms_days" <= 365);--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_paid_on_check" CHECK (("invoices"."payment_status" = 'PAID') = ("invoices"."paid_on" IS NOT NULL));
