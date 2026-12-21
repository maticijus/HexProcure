SET LOCAL lock_timeout = '5s';--> statement-breakpoint
ALTER TABLE "attachments" ADD COLUMN "einvoice_check" jsonb;--> statement-breakpoint
ALTER TABLE "invoice_lines" ADD COLUMN "tax_category" text;--> statement-breakpoint
ALTER TABLE "invoice_lines" ADD CONSTRAINT "invoice_lines_tax_category_check" CHECK ("invoice_lines"."tax_category" IS NULL OR "invoice_lines"."tax_category" IN ('S', 'Z', 'E', 'AE', 'K', 'G', 'O', 'L', 'M', 'B'));