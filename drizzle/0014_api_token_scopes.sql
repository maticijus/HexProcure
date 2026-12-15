-- Takes a short ACCESS EXCLUSIVE lock on api_tokens and requisitions (new columns,
-- constraints, one index) and creates idempotency_keys. Run it in a quiet window.
ALTER TABLE "api_tokens" ADD COLUMN "scopes" text[] DEFAULT '{}' NOT NULL;--> statement-breakpoint
UPDATE "api_tokens" SET "scopes" = ARRAY['legacy:full'];--> statement-breakpoint
ALTER TABLE "api_tokens" ADD COLUMN "created_by" uuid REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "api_tokens" ADD COLUMN "kind" text DEFAULT 'user' NOT NULL;--> statement-breakpoint
ALTER TABLE "api_tokens" ADD COLUMN "agent_label" text;--> statement-breakpoint
ALTER TABLE "api_tokens" ADD COLUMN "expires_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "api_tokens" ADD COLUMN "auto_approve_limit_minor" integer;--> statement-breakpoint
ALTER TABLE "api_tokens" ADD COLUMN "auto_approve_daily_limit_minor" integer;--> statement-breakpoint
ALTER TABLE "api_tokens" ADD COLUMN "auto_approve_currency" text;--> statement-breakpoint
ALTER TABLE "api_tokens" ADD CONSTRAINT "api_tokens_kind_ck" CHECK ("kind" IN ('user', 'agent'));--> statement-breakpoint
ALTER TABLE "api_tokens" ADD CONSTRAINT "api_tokens_agent_ck" CHECK ("kind" = 'user' OR ("agent_label" IS NOT NULL AND char_length("agent_label") <= 80 AND cardinality("scopes") > 0 AND NOT ('legacy:full' = ANY("scopes")) AND NOT ('jobs:run' = ANY("scopes"))));--> statement-breakpoint
ALTER TABLE "api_tokens" ADD CONSTRAINT "api_tokens_auto_approve_ck" CHECK (
  ("auto_approve_limit_minor" IS NULL AND "auto_approve_daily_limit_minor" IS NULL AND "auto_approve_currency" IS NULL)
  OR ("kind" = 'agent'
      AND "auto_approve_limit_minor" IS NOT NULL AND "auto_approve_daily_limit_minor" IS NOT NULL AND "auto_approve_currency" IS NOT NULL
      AND "auto_approve_limit_minor" > 0 AND "auto_approve_daily_limit_minor" >= "auto_approve_limit_minor"
      AND "auto_approve_currency" ~ '^[A-Z]{3}$'
      AND NOT ("scopes" && ARRAY['receipts:write', 'invoices:write', 'master-data:write']))
);--> statement-breakpoint
ALTER TABLE "requisitions" ADD COLUMN "auto_approved_token_id" uuid REFERENCES "api_tokens"("id");--> statement-breakpoint
ALTER TABLE "requisitions" ADD COLUMN "auto_approved_total_minor" integer;--> statement-breakpoint
ALTER TABLE "requisitions" ADD COLUMN "auto_approved_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "requisitions_auto_approved_idx" ON "requisitions" USING btree ("auto_approved_token_id", "auto_approved_at");--> statement-breakpoint
CREATE TABLE "idempotency_keys" (
	"token_id" uuid NOT NULL REFERENCES "api_tokens"("id") ON DELETE CASCADE,
	"key" text NOT NULL,
	"request_hash" text NOT NULL,
	"status_code" integer,
	"response" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "idempotency_keys_pk" PRIMARY KEY("token_id", "key")
);--> statement-breakpoint
CREATE INDEX "idempotency_keys_created_at_idx" ON "idempotency_keys" USING btree ("created_at");
