import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { pool } from "@/lib/db";
import { seedOrg, truncateAll } from "@/lib/testing/seed";
import { archiveSupplier, createSupplier } from "./suppliers";
import {
  archiveCategory,
  assertCategoriesPickable,
  createCategory,
  listCategories,
  listCategorySuppliers,
  listPickableCategories,
  listSupplierCategories,
  loadStarterCategories,
  parseCategoryInput,
  setCategorySuppliers,
  STARTER_CATEGORIES,
  updateCategory,
} from "./categories";

beforeEach(async () => {
  await truncateAll();
});

afterAll(async () => {
  await pool.end();
});

const input = (name: string, extra: Record<string, unknown> = {}) => ({
  name,
  code: null,
  parentId: null,
  ownerUserId: null,
  ...extra,
});

describe("categories: tree", () => {
  it("creates a top-level category and a child", async () => {
    const { finance, manager } = await seedOrg();
    const parent = await createCategory(input("IT", { code: "IT", ownerUserId: manager.id }), finance.id);
    const child = await createCategory(input("Laptops", { parentId: parent.id }), finance.id);
    expect(child.parentId).toBe(parent.id);
    expect(parent.ownerUserId).toBe(manager.id);
    expect((await listCategories()).map((c) => c.name)).toEqual(["IT", "Laptops"]);
  });

  it("rejects a duplicate active name per parent, ignoring case, but not across parents", async () => {
    const { finance } = await seedOrg();
    const a = await createCategory(input("Hardware"), finance.id);
    await expect(createCategory(input("hardware"), finance.id)).rejects.toMatchObject({ code: "INVALID_STATE" });
    const it = await createCategory(input("IT"), finance.id);
    const ops = await createCategory(input("Ops"), finance.id);
    await createCategory(input("Hardware", { parentId: it.id }), finance.id);
    await createCategory(input("Hardware", { parentId: ops.id }), finance.id);
    await expect(createCategory(input("HARDWARE", { parentId: it.id }), finance.id)).rejects.toMatchObject({
      code: "INVALID_STATE",
    });
    await archiveCategory(a.id, finance.id);
    await createCategory(input("Hardware"), finance.id);
  });

  it("enforces two levels, no cycles, no archived parent", async () => {
    const { finance } = await seedOrg();
    const top = await createCategory(input("IT"), finance.id);
    const child = await createCategory(input("Laptops", { parentId: top.id }), finance.id);
    const other = await createCategory(input("Facilities"), finance.id);
    await expect(createCategory(input("Gaming", { parentId: child.id }), finance.id)).rejects.toMatchObject({
      code: "VALIDATION",
      message: expect.stringMatching(/two levels/),
    });
    await expect(updateCategory(top.id, { parentId: other.id }, finance.id)).rejects.toMatchObject({
      code: "VALIDATION",
      message: expect.stringMatching(/has children/),
    });
    await expect(updateCategory(other.id, { parentId: other.id }, finance.id)).rejects.toMatchObject({ code: "VALIDATION" });
    await archiveCategory(other.id, finance.id);
    await expect(createCategory(input("Mail", { parentId: other.id }), finance.id)).rejects.toMatchObject({
      message: expect.stringMatching(/archived/),
    });
    await updateCategory(child.id, { parentId: null }, finance.id);
    expect((await updateCategory(top.id, { name: "Technology" }, finance.id)).name).toBe("Technology");
  });

  it("refuses to archive a parent with active children and edits to archived rows", async () => {
    const { finance } = await seedOrg();
    const top = await createCategory(input("IT"), finance.id);
    const child = await createCategory(input("Laptops", { parentId: top.id }), finance.id);
    await expect(archiveCategory(top.id, finance.id)).rejects.toMatchObject({ code: "VALIDATION" });
    await archiveCategory(child.id, finance.id);
    const archived = await archiveCategory(top.id, finance.id);
    expect(archived.archivedAt).not.toBeNull();
    expect((await archiveCategory(top.id, finance.id)).archivedAt).toEqual(archived.archivedAt);
    await expect(updateCategory(top.id, { name: "X" }, finance.id)).rejects.toMatchObject({ code: "INVALID_STATE" });
    expect(await listCategories()).toEqual([]);
    expect(await listCategories({ includeArchived: true })).toHaveLength(2);
  });

  it("rejects the reserved name, an unknown owner and an unknown id", async () => {
    const { finance } = await seedOrg();
    await expect(createCategory(input("uncategorised"), finance.id)).rejects.toMatchObject({ code: "VALIDATION" });
    await expect(
      createCategory(input("IT", { ownerUserId: crypto.randomUUID() }), finance.id),
    ).rejects.toMatchObject({ code: "VALIDATION", message: expect.stringMatching(/owner/) });
    await expect(archiveCategory(crypto.randomUUID(), finance.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("clears the owner and the code with null", async () => {
    const { finance, manager } = await seedOrg();
    const c = await createCategory(input("IT", { code: "IT", ownerUserId: manager.id }), finance.id);
    const cleared = await updateCategory(c.id, { code: null, ownerUserId: null }, finance.id);
    expect(cleared).toMatchObject({ code: null, ownerUserId: null });
  });
});

describe("tree races", () => {
  it("never ends up three levels deep when a child is added while its parent is moved", async () => {
    const { finance } = await seedOrg();
    for (let i = 0; i < 8; i++) {
      const a = await createCategory(input(`A${i}`), finance.id);
      const b = await createCategory(input(`B${i}`), finance.id);
      const results = await Promise.allSettled([
        createCategory(input(`Kid${i}`, { parentId: a.id }), finance.id),
        updateCategory(a.id, { parentId: b.id }, finance.id),
      ]);
      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      const rows = await listCategories();
      const byId = new Map(rows.map((r) => [r.id, r]));
      for (const r of rows) {
        const parent = r.parentId ? byId.get(r.parentId) : undefined;
        expect(parent?.parentId ?? null, r.name).toBeNull();
      }
    }
  });

  it("does not archive a parent while a child is being added", async () => {
    const { finance } = await seedOrg();
    for (let i = 0; i < 8; i++) {
      const a = await createCategory(input(`P${i}`), finance.id);
      await Promise.allSettled([
        createCategory(input(`C${i}`, { parentId: a.id }), finance.id),
        archiveCategory(a.id, finance.id),
      ]);
      const rows = await listCategories({ includeArchived: true });
      for (const r of rows.filter((x) => x.parentId === a.id && !x.archivedAt)) {
        expect(rows.find((x) => x.id === a.id)?.archivedAt, r.name).toBeNull();
      }
    }
  });
});

describe("move conflict message", () => {
  it("names the category when a move collides with a sibling name", async () => {
    const { finance } = await seedOrg();
    const a = await createCategory(input("A"), finance.id);
    const b = await createCategory(input("B"), finance.id);
    await createCategory(input("Hardware", { parentId: a.id }), finance.id);
    const other = await createCategory(input("Hardware", { parentId: b.id }), finance.id);
    await expect(updateCategory(other.id, { parentId: a.id }, finance.id)).rejects.toMatchObject({
      code: "INVALID_STATE",
      message: 'A category named "Hardware" already exists here',
    });
  });
});

describe("parseCategoryInput", () => {
  it("accepts optional fields and reports every problem", () => {
    expect(parseCategoryInput({ name: " IT " })).toEqual({ name: "IT", code: null, parentId: null, ownerUserId: null });
    expect(parseCategoryInput({ code: "X" }, true)).toEqual({ code: "X" });
    expect(() => parseCategoryInput({ name: "IT\nHardware" })).toThrow(/name must not contain control characters/);
    expect(() => parseCategoryInput({ name: "IT", code: "A\u0007B" })).toThrow(/code must not contain control characters/);
    expect(() => parseCategoryInput({ name: "", code: 5, parentId: "x", ownerUserId: "y" })).toThrow(
      /name is required; code is required; parentId must be a valid id; ownerUserId must be a valid id/,
    );
  });
});

describe("category suppliers", () => {
  it("sets, replaces and reads the supplier list with preferred flags", async () => {
    const { finance, supplier } = await seedOrg();
    const second = await createSupplier({ name: "Beta Ltd", email: null }, finance.id);
    const cat = await createCategory(input("IT"), finance.id);
    await setCategorySuppliers(
      cat.id,
      [{ supplierId: supplier.id, preferred: true }, { supplierId: second.id, preferred: false }],
      finance.id,
    );
    expect(await listCategorySuppliers(cat.id)).toEqual([
      { supplierId: second.id, name: "Beta Ltd", preferred: false },
      { supplierId: supplier.id, name: supplier.name, preferred: true },
    ].sort((a, b) => a.name.localeCompare(b.name)));
    await setCategorySuppliers(cat.id, [{ supplierId: second.id, preferred: true }], finance.id);
    expect(await listCategorySuppliers(cat.id)).toEqual([{ supplierId: second.id, name: "Beta Ltd", preferred: true }]);
    expect(await listSupplierCategories(second.id)).toEqual([{ categoryId: cat.id, name: "IT", preferred: true }]);
    expect(await listSupplierCategories(supplier.id)).toEqual([]);
    const child = await createCategory(input("Laptops", { parentId: cat.id }), finance.id);
    await setCategorySuppliers(child.id, [{ supplierId: supplier.id, preferred: false }], finance.id);
    expect(await listSupplierCategories(supplier.id)).toEqual([{ categoryId: child.id, name: "IT / Laptops", preferred: false }]);
  });

  it("rejects unknown, archived and repeated suppliers and archived categories", async () => {
    const { finance, supplier } = await seedOrg();
    const gone = await createSupplier({ name: "Gone Inc", email: null }, finance.id);
    await archiveSupplier(gone.id, finance.id);
    const cat = await createCategory(input("IT"), finance.id);
    await expect(
      setCategorySuppliers(cat.id, [{ supplierId: crypto.randomUUID(), preferred: false }], finance.id),
    ).rejects.toMatchObject({ code: "VALIDATION" });
    await expect(setCategorySuppliers(cat.id, [{ supplierId: gone.id, preferred: false }], finance.id)).rejects.toMatchObject({
      code: "VALIDATION",
    });
    await expect(
      setCategorySuppliers(cat.id, [{ supplierId: supplier.id, preferred: true }, { supplierId: supplier.id, preferred: false }], finance.id),
    ).rejects.toMatchObject({ code: "VALIDATION" });
    await archiveCategory(cat.id, finance.id);
    await expect(setCategorySuppliers(cat.id, [], finance.id)).rejects.toMatchObject({ code: "INVALID_STATE" });
  });
});

describe("starter categories", () => {
  it("loads the starter tree once and is idempotent", async () => {
    const { finance } = await seedOrg();
    expect(STARTER_CATEGORIES).toHaveLength(12);
    expect(await loadStarterCategories(finance.id)).toEqual({ created: 12, skipped: 0 });
    expect(await loadStarterCategories(finance.id)).toEqual({ created: 0, skipped: 12 });
    expect(await listCategories()).toHaveLength(12);
  });

  it("skips names that exist in any case and leaves archived ones archived", async () => {
    const { finance } = await seedOrg();
    await createCategory(input("travel"), finance.id);
    const office = await createCategory(input("Office supplies"), finance.id);
    await archiveCategory(office.id, finance.id);
    expect(await loadStarterCategories(finance.id)).toEqual({ created: 10, skipped: 2 });
    expect((await listCategories()).map((c) => c.name)).not.toContain("Office supplies");
  });
});

describe("pickable categories", () => {
  it("lists active categories with a path label and preferred supplier ids", async () => {
    const { finance, supplier } = await seedOrg();
    const top = await createCategory(input("IT"), finance.id);
    const child = await createCategory(input("Laptops", { parentId: top.id }), finance.id);
    await setCategorySuppliers(child.id, [{ supplierId: supplier.id, preferred: true }], finance.id);
    expect(await listPickableCategories()).toEqual([
      { id: top.id, name: "IT", parentId: null, preferredSupplierIds: [] },
      { id: child.id, name: "IT / Laptops", parentId: top.id, preferredSupplierIds: [supplier.id] },
    ]);
  });

  it("assertCategoriesPickable rejects unknown and archived ids and accepts none", async () => {
    const { finance } = await seedOrg();
    const cat = await createCategory(input("IT"), finance.id);
    await assertCategoriesPickable([]);
    await assertCategoriesPickable([cat.id, cat.id]);
    await expect(assertCategoriesPickable([crypto.randomUUID()])).rejects.toMatchObject({ code: "VALIDATION" });
    await archiveCategory(cat.id, finance.id);
    await expect(assertCategoriesPickable([cat.id])).rejects.toMatchObject({
      code: "VALIDATION",
      message: expect.stringMatching(/active category/),
    });
  });
});
