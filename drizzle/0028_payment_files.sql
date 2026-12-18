SET LOCAL lock_timeout = '5s';--> statement-breakpoint
ALTER TYPE "public"."invoice_payment_status" ADD VALUE 'SCHEDULED';--> statement-breakpoint
CREATE TABLE "payment_file_items" (
	"id" uuid PRIMARY KEY NOT NULL,
	"payment_file_id" uuid NOT NULL,
	"invoice_id" uuid NOT NULL,
	"amount_minor" bigint NOT NULL,
	"iban_last4" text NOT NULL,
	"released_at" timestamp with time zone,
	CONSTRAINT "payment_file_items_amount_positive" CHECK ("payment_file_items"."amount_minor" > 0)
);
--> statement-breakpoint
CREATE TABLE "payment_files" (
	"id" uuid PRIMARY KEY NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_user_id" uuid NOT NULL,
	"execution_date" date NOT NULL,
	"currency" text NOT NULL,
	"total_minor" bigint NOT NULL,
	"item_count" integer NOT NULL,
	"storage_key" text NOT NULL,
	"sha256" text NOT NULL,
	"size_bytes" integer NOT NULL,
	"cancelled_at" timestamp with time zone,
	"cancelled_by_user_id" uuid,
	CONSTRAINT "payment_files_total_positive" CHECK ("payment_files"."total_minor" > 0),
	CONSTRAINT "payment_files_count_positive" CHECK ("payment_files"."item_count" > 0)
);
--> statement-breakpoint
CREATE TABLE "supplier_bank_details" (
	"supplier_id" uuid PRIMARY KEY NOT NULL,
	"iban" text NOT NULL,
	"changed_by_user_id" uuid NOT NULL,
	"changed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"confirmed_by_user_id" uuid,
	"confirmed_at" timestamp with time zone,
	CONSTRAINT "supplier_bank_details_iban_shape" CHECK ("supplier_bank_details"."iban" ~ '^[A-Z]{2}[0-9]{2}[A-Z0-9]{11,30}$'),
	CONSTRAINT "supplier_bank_details_confirmation_pair" CHECK (("supplier_bank_details"."confirmed_by_user_id" IS NULL) = ("supplier_bank_details"."confirmed_at" IS NULL)),
	CONSTRAINT "supplier_bank_details_second_person" CHECK ("supplier_bank_details"."confirmed_by_user_id" <> "supplier_bank_details"."changed_by_user_id")
);
--> statement-breakpoint
ALTER TABLE "payment_file_items" ADD CONSTRAINT "payment_file_items_payment_file_id_payment_files_id_fk" FOREIGN KEY ("payment_file_id") REFERENCES "public"."payment_files"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_file_items" ADD CONSTRAINT "payment_file_items_invoice_id_invoices_id_fk" FOREIGN KEY ("invoice_id") REFERENCES "public"."invoices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_files" ADD CONSTRAINT "payment_files_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_files" ADD CONSTRAINT "payment_files_cancelled_by_user_id_users_id_fk" FOREIGN KEY ("cancelled_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_bank_details" ADD CONSTRAINT "supplier_bank_details_supplier_id_suppliers_id_fk" FOREIGN KEY ("supplier_id") REFERENCES "public"."suppliers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_bank_details" ADD CONSTRAINT "supplier_bank_details_changed_by_user_id_users_id_fk" FOREIGN KEY ("changed_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_bank_details" ADD CONSTRAINT "supplier_bank_details_confirmed_by_user_id_users_id_fk" FOREIGN KEY ("confirmed_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "payment_file_items_live_invoice_uq" ON "payment_file_items" USING btree ("invoice_id") WHERE "payment_file_items"."released_at" IS NULL;--> statement-breakpoint
CREATE INDEX "payment_file_items_file_idx" ON "payment_file_items" USING btree ("payment_file_id");