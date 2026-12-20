SET LOCAL lock_timeout = '5s';--> statement-breakpoint
CREATE TABLE "invoice_rule_sets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"template_key" text NOT NULL,
	"template_version" integer NOT NULL,
	"template_as_of" date NOT NULL,
	"rules" jsonb NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"applied_by_user_id" uuid,
	"applied_at" timestamp with time zone DEFAULT now() NOT NULL,
	"is_active" boolean,
	"deactivated_at" timestamp with time zone,
	"deactivated_by_user_id" uuid,
	CONSTRAINT "invoice_rule_sets_template_key" CHECK ("invoice_rule_sets"."template_key" IN ('eu', 'uk', 'us')),
	CONSTRAINT "invoice_rule_sets_active_true_or_null" CHECK ("invoice_rule_sets"."is_active" IS NULL OR "invoice_rule_sets"."is_active" = true),
	CONSTRAINT "invoice_rule_sets_deactivation" CHECK (("invoice_rule_sets"."is_active" IS NULL) = ("invoice_rule_sets"."deactivated_at" IS NOT NULL) AND ("invoice_rule_sets"."deactivated_at" IS NULL) = ("invoice_rule_sets"."deactivated_by_user_id" IS NULL))
);
--> statement-breakpoint
ALTER TABLE "invoice_rule_sets" ADD CONSTRAINT "invoice_rule_sets_applied_by_user_id_users_id_fk" FOREIGN KEY ("applied_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoice_rule_sets" ADD CONSTRAINT "invoice_rule_sets_deactivated_by_user_id_users_id_fk" FOREIGN KEY ("deactivated_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "invoice_rule_sets_one_active" ON "invoice_rule_sets" USING btree ("is_active");