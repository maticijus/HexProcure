ALTER TABLE "contracts" ADD COLUMN "category_id" uuid REFERENCES "categories"("id");--> statement-breakpoint
ALTER TABLE "rfqs" ADD COLUMN "category_id" uuid REFERENCES "categories"("id");--> statement-breakpoint
CREATE INDEX "contracts_category_idx" ON "contracts" USING btree ("category_id");--> statement-breakpoint
CREATE INDEX "rfqs_category_idx" ON "rfqs" USING btree ("category_id");
