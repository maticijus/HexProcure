import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { pool } from "@/lib/db";
import { seedOrg, truncateAll } from "@/lib/testing/seed";
import { apiRequest, bearerRequest, idParams, sessionCookie } from "@/lib/testing/api";
import { createApiToken } from "@/lib/services/api-tokens";
import { GET as list, POST as create } from "./route";
import { GET as getOne, PATCH as patch } from "./[id]/route";
import { POST as archive } from "./[id]/archive/route";
import { GET as getSuppliers, POST as setSuppliers } from "./[id]/suppliers/route";
import { POST as starter } from "./starter/route";
import { POST as importCsv } from "./import/route";
import { GET as options } from "../meta/options/route";

beforeEach(async () => {
  await truncateAll();
});

afterAll(async () => {
  await pool.end();
});

const ROLES = ["REQUESTER", "MANAGER", "FINANCE"] as const;

describe("/api/v1/categories", () => {
  it("lets ADMIN create, edit, archive and read back", async () => {
    const admin = await sessionCookie("ADMIN");
    const created = await create(apiRequest(admin, "POST", { name: "IT", code: "IT" }));
    expect(created.status).toBe(201);
    const top = await created.json();
    expect(top).toMatchObject({ name: "IT", code: "IT", parentId: null, ownerUserId: null, archivedAt: null });
    const child = await (await create(apiRequest(admin, "POST", { name: "Laptops", parentId: top.id }))).json();
    expect((await (await getOne(apiRequest(admin), idParams(child.id))).json()).parentId).toBe(top.id);
    expect((await (await patch(apiRequest(admin, "PATCH", { name: "Notebooks" }), idParams(child.id))).json()).name).toBe("Notebooks");
    expect((await archive(apiRequest(admin, "POST"), idParams(child.id))).status).toBe(200);
    expect((await (await list(apiRequest(admin))).json()).categories.map((c: { name: string }) => c.name)).toEqual(["IT"]);
    const all = await list(apiRequest(admin, "GET", undefined, "http://x/api/v1/categories?includeArchived=true"));
    expect((await all.json()).categories).toHaveLength(2);
  });

  it("keeps every other role read-only", async () => {
    const admin = await sessionCookie("ADMIN");
    const cat = await (await create(apiRequest(admin, "POST", { name: "Ops" }))).json();
    for (const role of ROLES) {
      const cookie = await sessionCookie(role);
      expect((await create(apiRequest(cookie, "POST", { name: "X" }))).status).toBe(403);
      expect((await patch(apiRequest(cookie, "PATCH", { name: "X" }), idParams(cat.id))).status).toBe(403);
      expect((await archive(apiRequest(cookie, "POST"), idParams(cat.id))).status).toBe(403);
      expect((await setSuppliers(apiRequest(cookie, "POST", { suppliers: [] }), idParams(cat.id))).status).toBe(403);
      expect((await starter(apiRequest(cookie, "POST"))).status).toBe(403);
      expect((await importCsv(apiRequest(cookie, "POST", "name\nX"))).status).toBe(403);
      expect((await list(apiRequest(cookie))).status).toBe(200);
      expect((await getOne(apiRequest(cookie), idParams(cat.id))).status).toBe(200);
      expect((await getSuppliers(apiRequest(cookie), idParams(cat.id))).status).toBe(200);
    }
    expect((await list(apiRequest(null))).status).toBe(403);
  });

  it("reports validation, tree and conflict errors with the usual codes", async () => {
    const admin = await sessionCookie("ADMIN");
    const bad = await create(apiRequest(admin, "POST", { name: 7, parentId: "x" }));
    expect(bad.status).toBe(400);
    expect((await bad.json()).error.message).toBe("name is required; parentId must be a valid id");
    const top = await (await create(apiRequest(admin, "POST", { name: "IT" }))).json();
    expect((await create(apiRequest(admin, "POST", { name: "it" }))).status).toBe(409);
    const child = await (await create(apiRequest(admin, "POST", { name: "Laptops", parentId: top.id }))).json();
    expect((await create(apiRequest(admin, "POST", { name: "Deep", parentId: child.id }))).status).toBe(400);
    expect((await archive(apiRequest(admin, "POST"), idParams(top.id))).status).toBe(400);
    expect((await getOne(apiRequest(admin), idParams("nope"))).status).toBe(404);
  });
});

describe("/api/v1/categories/:id/suppliers", () => {
  it("sets and reads the supplier list", async () => {
    const s = await seedOrg();
    const admin = await sessionCookie("ADMIN");
    const cat = await (await create(apiRequest(admin, "POST", { name: "IT" }))).json();
    const res = await setSuppliers(
      apiRequest(admin, "POST", { suppliers: [{ supplierId: s.supplier.id, preferred: true }] }),
      idParams(cat.id),
    );
    expect(res.status).toBe(200);
    const expected = { suppliers: [{ supplierId: s.supplier.id, name: s.supplier.name, preferred: true }] };
    expect(await res.json()).toEqual(expected);
    expect(await (await getSuppliers(apiRequest(admin), idParams(cat.id))).json()).toEqual(expected);
  });

  it("validates the body", async () => {
    const s = await seedOrg();
    const admin = await sessionCookie("ADMIN");
    const cat = await (await create(apiRequest(admin, "POST", { name: "IT" }))).json();
    for (const body of [{}, { suppliers: "x" }, { suppliers: [{ supplierId: "x" }] }, { suppliers: [{ supplierId: s.supplier.id, preferred: "yes" }] }]) {
      expect((await setSuppliers(apiRequest(admin, "POST", body), idParams(cat.id))).status).toBe(400);
    }
    const ok = await setSuppliers(apiRequest(admin, "POST", { suppliers: [{ supplierId: s.supplier.id }] }), idParams(cat.id));
    expect((await ok.json()).suppliers[0].preferred).toBe(false);
  });
});

describe("POST /api/v1/categories/starter", () => {
  it("loads the starter tree and reports created and skipped", async () => {
    const admin = await sessionCookie("ADMIN");
    expect(await (await starter(apiRequest(admin, "POST"))).json()).toEqual({ created: 12, skipped: 0 });
    expect(await (await starter(apiRequest(admin, "POST"))).json()).toEqual({ created: 0, skipped: 12 });
  });
});

describe("POST /api/v1/categories/import", () => {
  const csv = (admin: string, text: string) =>
    importCsv(new Request("http://x/api/v1/categories/import", { method: "POST", headers: { cookie: admin, "content-type": "text/csv" }, body: text }));

  it("creates categories with code and parent by name and skips known names", async () => {
    const admin = await sessionCookie("ADMIN");
    const res = await csv(admin, "name,code,parent\nIT,IT,\nLaptops,LAP,IT\nIT,,\nOrphan,,Missing\n");
    expect(await res.json()).toEqual({
      created: 2,
      updated: 0,
      skipped: 1,
      errors: [{ row: 5, message: 'Parent category "Missing" not found' }],
    });
    const rows = (await (await list(apiRequest(admin))).json()).categories;
    expect(rows.map((c: { name: string; code: string | null }) => [c.name, c.code])).toEqual([["IT", "IT"], ["Laptops", "LAP"]]);
  });

  it("survives two imports of the same names at once", async () => {
    const admin = await sessionCookie("ADMIN");
    const responses = await Promise.all([csv(admin, "name\nIT\nFacilities\n"), csv(admin, "name\nIT\nFacilities\n")]);
    expect(responses.map((r) => r.status)).toEqual([200, 200]);
    const results = await Promise.all(responses.map((r) => r.json()));
    expect(results.reduce((n, r) => n + r.created, 0)).toBe(2);
    expect(results.every((r) => r.errors.length === 0)).toBe(true);
  });

  it("rejects a wrong header", async () => {
    const admin = await sessionCookie("ADMIN");
    expect((await csv(admin, "title\nX")).status).toBe(400);
  });
});

describe("GET /api/v1/meta/options", () => {
  it("lists active categories with a path label and preferred supplier ids", async () => {
    const s = await seedOrg();
    const admin = await sessionCookie("ADMIN");
    const top = await (await create(apiRequest(admin, "POST", { name: "IT" }))).json();
    const child = await (await create(apiRequest(admin, "POST", { name: "Laptops", parentId: top.id }))).json();
    await setSuppliers(apiRequest(admin, "POST", { suppliers: [{ supplierId: s.supplier.id, preferred: true }] }), idParams(child.id));
    const body = await (await options(apiRequest(admin))).json();
    expect(body.categories).toEqual([
      { id: top.id, name: "IT", parentId: null, preferredSupplierIds: [] },
      { id: child.id, name: "IT / Laptops", parentId: top.id, preferredSupplierIds: [s.supplier.id] },
    ]);
  });
});

describe("/api/v1/categories for an agent token", () => {
  it("leaves archived categories out unless includeArchived is asked for", async () => {
    const admin = await sessionCookie("ADMIN");
    await create(apiRequest(admin, "POST", { name: "Live" }));
    const old = await (await create(apiRequest(admin, "POST", { name: "Old" }))).json();
    await archive(apiRequest(admin, "POST"), idParams(old.id));
    const org = await seedOrg();
    const { plaintext } = await createApiToken({ name: "bot", userId: org.manager.id, kind: "agent", agentLabel: "Bot", scopes: ["categories:read"] });
    const names = async (url: string) => (await (await list(bearerRequest(plaintext, "GET", undefined, url))).json()).categories.map((c: { name: string }) => c.name);
    expect(await names("http://x/api/v1/categories")).toEqual(["Live"]);
  });
});
