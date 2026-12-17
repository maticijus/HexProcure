SET LOCAL lock_timeout = '5s';
ALTER TABLE "invoice_lines" ADD COLUMN "tax_rate_bps" integer;--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN "stated_tax_minor" integer;--> statement-breakpoint
ALTER TABLE "invoice_lines" ADD CONSTRAINT "invoice_lines_tax_rate_bps_check" CHECK ("invoice_lines"."tax_rate_bps" >= 0 AND "invoice_lines"."tax_rate_bps" <= 10000);--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_stated_tax_minor_check" CHECK ("invoices"."stated_tax_minor" >= 0);