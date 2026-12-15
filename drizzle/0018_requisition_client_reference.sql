-- Adds a nullable column and an index on requisitions: a brief lock, run in a quiet window.
ALTER TABLE "requisitions" ADD COLUMN "client_reference" text;--> statement-breakpoint
CREATE INDEX "requisition_client_reference_idx" ON "requisitions" ("client_reference") WHERE "client_reference" IS NOT NULL;
