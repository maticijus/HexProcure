import { sql } from "drizzle-orm";
import { boolean, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid, type AnyPgColumn } from "drizzle-orm/pg-core";
import { suppliers, users } from "../schema";

// schema.ts re-exports this file, so every cross-table reference stays lazy.
export const categories = pgTable("categories", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  code: text("code"),
  parentId: uuid("parent_id").references((): AnyPgColumn => categories.id),
  ownerUserId: uuid("owner_user_id").references(() => users.id),
  archivedAt: timestamp("archived_at", { withTimezone: true }),
}, (t) => [
  uniqueIndex("categories_active_name_top_uq")
    .on(sql`lower(${t.name})`)
    .where(sql`${t.archivedAt} IS NULL AND ${t.parentId} IS NULL`),
  uniqueIndex("categories_active_name_child_uq")
    .on(t.parentId, sql`lower(${t.name})`)
    .where(sql`${t.archivedAt} IS NULL AND ${t.parentId} IS NOT NULL`),
]);

export const categorySuppliers = pgTable("category_suppliers", {
  categoryId: uuid("category_id").notNull().references(() => categories.id),
  supplierId: uuid("supplier_id").notNull().references(() => suppliers.id),
  preferred: boolean("preferred").notNull().default(false),
}, (t) => [primaryKey({ columns: [t.categoryId, t.supplierId] })]);
