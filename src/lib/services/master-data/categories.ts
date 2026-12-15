import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { db } from "@/lib/db";
import { categories, categorySuppliers, suppliers, users } from "@/lib/db/schema";
import { BodyReader, definedOnly } from "@/lib/api/validate";
import {
  assertArchivable,
  assertValidParent,
  UNCATEGORISED_KEY,
  type CategoryNode,
} from "@/domain/categories";
import { audit, DomainError, pgErrorCode, type DbOrTx } from "@/lib/services/p2p/shared";

export type Category = typeof categories.$inferSelect;
export interface CategoryInput {
  name: string;
  code: string | null;
  parentId: string | null;
  ownerUserId: string | null;
}

/** Top-level groups a small company buys. Data, stored in English. */
export const STARTER_CATEGORIES = [
  "IT hardware",
  "Software and subscriptions",
  "Office supplies",
  "Facilities",
  "Marketing",
  "Professional services",
  "Travel",
  "Logistics",
  "Raw materials",
  "Equipment and tools",
  "Telecom",
  "Other",
] as const;

export function parseCategoryInput(body: unknown, partial = false): Partial<CategoryInput> {
  const reader = new BodyReader(body, partial);
  const input = definedOnly({
    name: reader.singleLine("name"),
    code: reader.optionalSingleLine("code", 40),
    parentId: reader.optionalUuid("parentId"),
    ownerUserId: reader.optionalUuid("ownerUserId"),
  });
  reader.done();
  return input;
}

export function parseCategorySuppliers(body: unknown): CategorySupplierInput[] {
  const list = new BodyReader(body).items("suppliers", 500);
  return list.map((item) => {
    const reader = new BodyReader(item);
    const supplierId = reader.uuid("supplierId");
    const preferred = reader.optionalBool("preferred");
    reader.done();
    return { supplierId: supplierId!, preferred: preferred ?? false };
  });
}

export async function listCategories(opts: { includeArchived?: boolean } = {}) {
  return db
    .select()
    .from(categories)
    .where(opts.includeArchived ? undefined : isNull(categories.archivedAt))
    .orderBy(asc(categories.name));
}

export async function getCategory(id: string, tx: DbOrTx = db): Promise<Category> {
  const [row] = await tx.select().from(categories).where(eq(categories.id, id));
  if (!row) throw new DomainError("NOT_FOUND", "Category not found");
  return row;
}

/** The tree is tiny and its depth rule spans rows, so every write takes one lock. */
export async function lockTree(tx: DbOrTx): Promise<void> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(${TREE_LOCK})`);
}

const TREE_LOCK = 7_210_017;

async function loadNodes(tx: DbOrTx): Promise<CategoryNode[]> {
  const rows = await tx.select().from(categories);
  return rows.map((r) => ({ id: r.id, name: r.name, parentId: r.parentId, archived: r.archivedAt !== null }));
}

function rule(check: () => void): void {
  try {
    check();
  } catch (error) {
    throw new DomainError("VALIDATION", (error as Error).message);
  }
}

export function assertNameAllowed(name: string | undefined): void {
  if (name?.toLowerCase() === UNCATEGORISED_KEY.toLowerCase()) {
    throw new DomainError("VALIDATION", `"${UNCATEGORISED_KEY}" is reserved for lines without a category`);
  }
}

async function assertOwner(tx: DbOrTx, ownerUserId: string | null | undefined): Promise<void> {
  if (!ownerUserId) return;
  const [owner] = await tx.select({ id: users.id }).from(users).where(eq(users.id, ownerUserId));
  if (!owner) throw new DomainError("VALIDATION", "ownerUserId must be an existing user");
}

export function nameConflict(error: unknown, name: string): unknown {
  return pgErrorCode(error) === "23505"
    ? new DomainError("INVALID_STATE", `A category named "${name}" already exists here`)
    : error;
}

export async function createCategory(input: CategoryInput, actorUserId: string): Promise<Category> {
  assertNameAllowed(input.name);
  try {
    return await db.transaction(async (tx) => {
      await lockTree(tx);
      const nodes = await loadNodes(tx);
      rule(() => assertValidParent(nodes, null, input.parentId));
      await assertOwner(tx, input.ownerUserId);
      const [row] = await tx.insert(categories).values(input).returning();
      await audit(tx, "category", row.id, "CREATED", actorUserId);
      return row;
    });
  } catch (error) {
    throw nameConflict(error, input.name);
  }
}

export async function updateCategory(
  id: string,
  patch: Partial<CategoryInput>,
  actorUserId: string,
): Promise<Category> {
  assertNameAllowed(patch.name);
  let currentName = "";
  try {
    return await db.transaction(async (tx) => {
      await lockTree(tx);
      const current = await getCategory(id, tx);
      currentName = current.name;
      if (current.archivedAt) throw new DomainError("INVALID_STATE", "Archived categories cannot be edited");
      if (Object.keys(patch).length === 0) return current;
      if (patch.parentId !== undefined) {
        const nodes = await loadNodes(tx);
        rule(() => assertValidParent(nodes, id, patch.parentId ?? null));
      }
      await assertOwner(tx, patch.ownerUserId);
      const [row] = await tx.update(categories).set(patch).where(eq(categories.id, id)).returning();
      await audit(tx, "category", id, "UPDATED", actorUserId, { fields: Object.keys(patch) });
      return row;
    });
  } catch (error) {
    throw nameConflict(error, patch.name ?? currentName);
  }
}

export async function archiveCategory(id: string, actorUserId: string): Promise<Category> {
  return db.transaction(async (tx) => {
    await lockTree(tx);
    const current = await getCategory(id, tx);
    if (current.archivedAt) return current;
    const nodes = await loadNodes(tx);
    rule(() => assertArchivable(nodes, id));
    const [row] = await tx.update(categories).set({ archivedAt: new Date() }).where(eq(categories.id, id)).returning();
    await audit(tx, "category", id, "ARCHIVED", actorUserId);
    return row;
  });
}

export interface CategorySupplierInput {
  supplierId: string;
  preferred: boolean;
}

export async function listCategorySuppliers(categoryId: string) {
  return db
    .select({ supplierId: suppliers.id, name: suppliers.name, preferred: categorySuppliers.preferred })
    .from(categorySuppliers)
    .innerJoin(suppliers, eq(suppliers.id, categorySuppliers.supplierId))
    .where(and(eq(categorySuppliers.categoryId, categoryId), isNull(suppliers.archivedAt)))
    .orderBy(asc(suppliers.name));
}

/** Every supplier link of every active category, for the admin tree. */
export async function listAllCategorySuppliers() {
  return db
    .select({ categoryId: categorySuppliers.categoryId, supplierId: suppliers.id, name: suppliers.name, preferred: categorySuppliers.preferred })
    .from(categorySuppliers)
    .innerJoin(suppliers, eq(suppliers.id, categorySuppliers.supplierId))
    .where(isNull(suppliers.archivedAt))
    .orderBy(asc(suppliers.name));
}

export async function listSupplierCategories(supplierId: string) {
  const parent = alias(categories, "parent");
  const rows = await db
    .select({ categoryId: categories.id, name: categories.name, parentName: parent.name, preferred: categorySuppliers.preferred })
    .from(categorySuppliers)
    .innerJoin(categories, eq(categories.id, categorySuppliers.categoryId))
    .leftJoin(parent, eq(parent.id, categories.parentId))
    .where(and(eq(categorySuppliers.supplierId, supplierId), isNull(categories.archivedAt)));
  return rows
    .map((r) => ({ categoryId: r.categoryId, name: r.parentName ? `${r.parentName} / ${r.name}` : r.name, preferred: r.preferred }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

async function assertActiveSuppliers(tx: DbOrTx, ids: string[]): Promise<void> {
  if (new Set(ids).size !== ids.length) throw new DomainError("VALIDATION", "A supplier can be listed only once");
  if (ids.length === 0) return;
  const active = await tx
    .select({ id: suppliers.id })
    .from(suppliers)
    .where(and(inArray(suppliers.id, ids), isNull(suppliers.archivedAt)));
  if (active.length !== ids.length) throw new DomainError("VALIDATION", "supplierId must be an active supplier");
}

/** Replaces the whole supplier list of one category. */
export async function setCategorySuppliers(
  categoryId: string,
  entries: CategorySupplierInput[],
  actorUserId: string,
): Promise<void> {
  const current = await getCategory(categoryId);
  if (current.archivedAt) throw new DomainError("INVALID_STATE", "Archived categories cannot be edited");
  await db.transaction(async (tx) => {
    await assertActiveSuppliers(tx, entries.map((e) => e.supplierId));
    await tx.delete(categorySuppliers).where(eq(categorySuppliers.categoryId, categoryId));
    if (entries.length > 0) {
      await tx.insert(categorySuppliers).values(entries.map((e) => ({ ...e, categoryId })));
    }
    await audit(tx, "category", categoryId, "SUPPLIERS_SET", actorUserId, { count: entries.length });
  });
}

/** Creates the starter groups that do not exist yet. A name that exists in any
 *  case, archived or not, is left alone so an admin's choice is never undone. */
export async function loadStarterCategories(actorUserId: string) {
  const created = await db.transaction(async (tx) => {
    let count = 0;
    for (const name of STARTER_CATEGORIES) {
      const taken = await tx
        .select({ id: categories.id })
        .from(categories)
        .where(and(sql`lower(${categories.name}) = lower(${name})`, isNull(categories.parentId)));
      if (taken.length > 0) continue;
      const [row] = await tx.insert(categories).values({ name }).onConflictDoNothing().returning();
      if (!row) continue;
      await audit(tx, "category", row.id, "CREATED", actorUserId, { source: "starter" });
      count++;
    }
    return count;
  });
  return { created, skipped: STARTER_CATEGORIES.length - created };
}

/** Active categories for pickers: path label plus the suppliers marked preferred. */
export async function listPickableCategories() {
  const rows = await listCategories();
  const names = new Map(rows.map((r) => [r.id, r.name]));
  const preferred = await db
    .select({ categoryId: categorySuppliers.categoryId, supplierId: categorySuppliers.supplierId })
    .from(categorySuppliers)
    .innerJoin(suppliers, eq(suppliers.id, categorySuppliers.supplierId))
    .where(and(eq(categorySuppliers.preferred, true), isNull(suppliers.archivedAt)));
  return rows
    .map((r) => ({
      id: r.id,
      name: r.parentId && names.has(r.parentId) ? `${names.get(r.parentId)} / ${r.name}` : r.name,
      parentId: r.parentId,
      preferredSupplierIds: preferred.filter((p) => p.categoryId === r.id).map((p) => p.supplierId),
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** New requisition lines may only reference active categories. */
export async function assertCategoriesPickable(ids: string[]): Promise<void> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return;
  const active = await db
    .select({ id: categories.id })
    .from(categories)
    .where(and(inArray(categories.id, unique), isNull(categories.archivedAt)));
  if (active.length !== unique.length) {
    throw new DomainError("VALIDATION", "categoryId must be an active category");
  }
}
