CREATE TABLE "categories" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"code" text,
	"parent_id" uuid,
	"owner_user_id" uuid,
	"archived_at" timestamptz
);--> statement-breakpoint
ALTER TABLE "categories" ADD CONSTRAINT "categories_parent_id_categories_id_fk" FOREIGN KEY ("parent_id") REFERENCES "categories"("id");--> statement-breakpoint
ALTER TABLE "categories" ADD CONSTRAINT "categories_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "users"("id");--> statement-breakpoint
CREATE UNIQUE INDEX "categories_active_name_top_uq" ON "categories" USING btree (lower("name")) WHERE "categories"."archived_at" IS NULL AND "categories"."parent_id" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "categories_active_name_child_uq" ON "categories" USING btree ("parent_id", lower("name")) WHERE "categories"."archived_at" IS NULL AND "categories"."parent_id" IS NOT NULL;--> statement-breakpoint
CREATE TABLE "category_suppliers" (
	"category_id" uuid NOT NULL,
	"supplier_id" uuid NOT NULL,
	"preferred" boolean DEFAULT false NOT NULL,
	CONSTRAINT "category_suppliers_category_id_supplier_id_pk" PRIMARY KEY ("category_id", "supplier_id")
);--> statement-breakpoint
ALTER TABLE "category_suppliers" ADD CONSTRAINT "category_suppliers_category_id_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "categories"("id");--> statement-breakpoint
ALTER TABLE "category_suppliers" ADD CONSTRAINT "category_suppliers_supplier_id_suppliers_id_fk" FOREIGN KEY ("supplier_id") REFERENCES "suppliers"("id");--> statement-breakpoint
ALTER TABLE "requisition_lines" ADD COLUMN "category_id" uuid REFERENCES "categories"("id");--> statement-breakpoint
ALTER TABLE "po_lines" ADD COLUMN "category_id" uuid REFERENCES "categories"("id");--> statement-breakpoint
ALTER TABLE "order_template_lines" ADD COLUMN "category_id" uuid REFERENCES "categories"("id");
