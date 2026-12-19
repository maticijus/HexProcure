SET LOCAL lock_timeout = '5s';--> statement-breakpoint
ALTER TYPE "public"."invoice_status" ADD VALUE 'REJECTED';--> statement-breakpoint
ALTER TYPE "public"."invoice_status" ADD VALUE 'VOIDED';--> statement-breakpoint
DROP INDEX "invoice_supplier_number_uq";--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN "created_by_user_id" uuid;--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN "approved_by_user_id" uuid;--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN "closed_by_user_id" uuid;--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN "closed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN "close_reason" text;--> statement-breakpoint
ALTER TABLE "payment_file_items" ADD COLUMN "released_by_user_id" uuid;--> statement-breakpoint
ALTER TABLE "payment_file_items" ADD COLUMN "release_reason" text;--> statement-breakpoint
ALTER TABLE "payment_files" ADD COLUMN "sent_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "payment_files" ADD COLUMN "sent_by_user_id" uuid;--> statement-breakpoint
UPDATE invoices i SET created_by_user_id = (SELECT a.actor_user_id FROM audit_events a WHERE a.entity_type = 'invoice' AND a.entity_id = i.id AND a.action = 'CREATED' ORDER BY a.created_at, a.id LIMIT 1);--> statement-breakpoint
UPDATE invoices i SET approved_by_user_id = (SELECT a.actor_user_id FROM audit_events a WHERE a.entity_type = 'invoice' AND a.entity_id = i.id AND a.action = 'APPROVED' ORDER BY a.created_at DESC, a.id DESC LIMIT 1) WHERE i.status = 'APPROVED';--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_approved_by_user_id_users_id_fk" FOREIGN KEY ("approved_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_closed_by_user_id_users_id_fk" FOREIGN KEY ("closed_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_file_items" ADD CONSTRAINT "payment_file_items_released_by_user_id_users_id_fk" FOREIGN KEY ("released_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_files" ADD CONSTRAINT "payment_files_sent_by_user_id_users_id_fk" FOREIGN KEY ("sent_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "invoice_supplier_number_uq" ON "invoices" USING btree ("supplier_id","number") WHERE "invoices"."closed_at" IS NULL;--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_closed_check" CHECK (("invoices"."status"::text IN ('REJECTED', 'VOIDED')) = ("invoices"."closed_at" IS NOT NULL) AND ("invoices"."closed_at" IS NULL) = ("invoices"."closed_by_user_id" IS NULL) AND ("invoices"."closed_at" IS NULL) = ("invoices"."close_reason" IS NULL));--> statement-breakpoint
ALTER TABLE "payment_files" ADD CONSTRAINT "payment_files_sent_pair" CHECK (("payment_files"."sent_at" IS NULL) = ("payment_files"."sent_by_user_id" IS NULL));--> statement-breakpoint
ALTER TABLE "payment_files" ADD CONSTRAINT "payment_files_cancelled_pair" CHECK (("payment_files"."cancelled_at" IS NULL) = ("payment_files"."cancelled_by_user_id" IS NULL));--> statement-breakpoint
ALTER TABLE "payment_files" ADD CONSTRAINT "payment_files_sent_not_cancelled" CHECK ("payment_files"."sent_at" IS NULL OR "payment_files"."cancelled_at" IS NULL);