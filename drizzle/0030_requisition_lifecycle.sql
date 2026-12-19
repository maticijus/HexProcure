SET LOCAL lock_timeout = '5s';--> statement-breakpoint
ALTER TYPE "public"."requisition_status" ADD VALUE 'CANCELLED';--> statement-breakpoint
ALTER TABLE "approvals" ADD COLUMN "superseded_at" timestamp with time zone;