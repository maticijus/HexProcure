ALTER TYPE "public"."attachment_entity_type" ADD VALUE 'contract';--> statement-breakpoint
CREATE TYPE "public"."contract_type" AS ENUM('MSA', 'SUPPLY', 'SERVICE', 'LICENCE', 'LEASE', 'NDA', 'OTHER');--> statement-breakpoint
CREATE TYPE "public"."contract_status" AS ENUM('DRAFT', 'ACTIVE', 'TERMINATED');--> statement-breakpoint
CREATE SEQUENCE "contract_number_seq";--> statement-breakpoint
CREATE TABLE "contracts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"number" text NOT NULL,
	"supplier_id" uuid NOT NULL,
	"title" text NOT NULL,
	"type" "contract_type" NOT NULL,
	"status" "contract_status" DEFAULT 'DRAFT' NOT NULL,
	"start_date" date NOT NULL,
	"end_date" date,
	"notice_period_days" integer,
	"auto_renew" boolean DEFAULT false NOT NULL,
	"renewal_term_months" integer,
	"total_value_minor" bigint,
	"currency" text DEFAULT 'EUR' NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"cost_center_id" uuid,
	"notes" text,
	"terminated_at" timestamp with time zone,
	"termination_reason" text,
	"last_alerted_for_deadline" date,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "contracts_number_unique" UNIQUE("number"),
	CONSTRAINT "contracts_end_after_start" CHECK ("end_date" IS NULL OR "end_date" >= "start_date"),
	CONSTRAINT "contracts_value_nonneg" CHECK ("total_value_minor" IS NULL OR "total_value_minor" >= 0),
	CONSTRAINT "contracts_notice_nonneg" CHECK ("notice_period_days" IS NULL OR "notice_period_days" >= 0),
	CONSTRAINT "contracts_renewal_term_pos" CHECK ("renewal_term_months" IS NULL OR "renewal_term_months" > 0),
	CONSTRAINT "contracts_auto_renew_terms" CHECK (NOT "auto_renew" OR ("renewal_term_months" IS NOT NULL AND "end_date" IS NOT NULL))
);--> statement-breakpoint
ALTER TABLE "contracts" ADD CONSTRAINT "contracts_supplier_id_suppliers_id_fk" FOREIGN KEY ("supplier_id") REFERENCES "public"."suppliers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contracts" ADD CONSTRAINT "contracts_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contracts" ADD CONSTRAINT "contracts_cost_center_id_cost_centers_id_fk" FOREIGN KEY ("cost_center_id") REFERENCES "public"."cost_centers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contracts" ADD CONSTRAINT "contracts_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "contracts_supplier_idx" ON "contracts" USING btree ("supplier_id");--> statement-breakpoint
CREATE INDEX "contracts_owner_idx" ON "contracts" USING btree ("owner_user_id");--> statement-breakpoint
CREATE INDEX "contracts_status_end_idx" ON "contracts" USING btree ("status","end_date");
