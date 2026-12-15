import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { eq } from "drizzle-orm";
import { db, pool } from "@/lib/db";
import { poLines, requisitionLines, requisitions } from "@/lib/db/schema";
import { seedOrg, truncateAll } from "@/lib/testing/seed";
import { sessionCookie, apiRequest, idParams } from "@/lib/testing/api";
import { createPurchaseOrder, submitRequisition } from "@/lib/services/p2p";
import { createApiToken, verifyApiToken } from "@/lib/services/api-tokens";
import { POST as createCategoryRoute } from "@/app/api/v1/categories/route";
import { bearerRequest } from "@/lib/testing/api";
import { createOrderTemplate, generateDueRequisitions } from "@/lib/services/recurring";
import { archiveCategory, createCategory } from "@/lib/services/master-data/categories";
import { POST as createRequisition } from "@/app/api/v1/requisitions/route";
import { GET as getRequisitionRoute } from "@/app/api/v1/requisitions/[id]/route";
import { GET as getPurchaseOrderRoute } from "@/app/api/v1/purchase-orders/[id]/route";
import { GET as poLinesRoute } from "@/app/api/v1/purchase-orders/[id]/lines/route";
import { POST as createTemplateRoute } from "@/app/api/v1/order-templates/route";

beforeEach(async () => {
  await truncateAll();
});

afterAll(async () => {
  await pool.end();
});

const cat = (name: string, actor: string) =>
  createCategory({ name, code: null, parentId: null, ownerUserId: null }, actor);

async function approvedRequisitionWith(categoryIds: (string | null)[], s: Awaited<ReturnType<typeof seedOrg>>) {
  const [req] = await db
    .insert(requisitions)
    .values({ requesterId: s.requester.id, supplierId: s.supplier.id, costCenterId: s.cc.id, status: "APPROVED" })
    .returning();
  await db.insert(requisitionLines).values(
    categoryIds.map((categoryId, i) => ({
      requisitionId: req.id,
      description: `Line ${i}`,
      quantity: 1,
      unitPriceMinor: 1000,
      categoryId,
    })),
  );
  return req;
}

describe("requisition lines with a category", () => {
  it("stores categoryId per line and returns it on the requisition", async () => {
    const s = await seedOrg();
    const it = await cat("IT", s.finance.id);
    const cookie = await sessionCookie("ADMIN");
    const res = await createRequisition(
      apiRequest(cookie, "POST", {
        supplierId: s.supplier.id,
        costCenterId: s.cc.id,
        lines: [
          { description: "Laptop", quantity: 1, unitPriceMinor: 100, categoryId: it.id },
          { description: "Pens", quantity: 1, unitPriceMinor: 100 },
        ],
      }),
    );
    expect(res.status).toBe(201);
    const { id } = await res.json();
    const body = await (await getRequisitionRoute(apiRequest(cookie), idParams(id))).json();
    expect(body.lines.map((l: { description: string; categoryId: string | null }) => [l.description, l.categoryId])).toEqual([
      ["Laptop", it.id],
      ["Pens", null],
    ]);
  });

  it("rejects unknown, archived and malformed category ids", async () => {
    const s = await seedOrg();
    const old = await cat("Old", s.finance.id);
    await archiveCategory(old.id, s.finance.id);
    const cookie = await sessionCookie("ADMIN");
    for (const categoryId of [crypto.randomUUID(), old.id, "not-a-uuid", 5]) {
      const res = await createRequisition(
        apiRequest(cookie, "POST", {
          supplierId: s.supplier.id,
          costCenterId: s.cc.id,
          lines: [{ description: "X", quantity: 1, unitPriceMinor: 1, categoryId }],
        }),
      );
      expect(res.status).toBe(400);
      expect((await res.json()).error.message).toMatch(/categoryId/);
    }
    expect(await db.select().from(requisitions)).toHaveLength(0);
  });
});

describe("PO line creation copies the category", () => {
  it("createPurchaseOrder copies each requisition line category, even if archived since approval", async () => {
    const s = await seedOrg();
    const it = await cat("IT", s.finance.id);
    const fac = await cat("Facilities", s.finance.id);
    const req = await approvedRequisitionWith([it.id, fac.id, null], s);
    await archiveCategory(fac.id, s.finance.id);
    const { purchaseOrderId } = await createPurchaseOrder(req.id, s.manager.id);
    const lines = await db.select().from(poLines).where(eq(poLines.purchaseOrderId, purchaseOrderId));
    expect(lines.map((l) => [l.description, l.categoryId]).sort()).toEqual([
      ["Line 0", it.id],
      ["Line 1", fac.id],
      ["Line 2", null],
    ]);
    const cookie = await sessionCookie("REQUESTER");
    const detail = await (await getPurchaseOrderRoute(apiRequest(cookie), idParams(purchaseOrderId))).json();
    expect(detail.lines.map((l: { categoryId: string | null }) => l.categoryId).sort()).toEqual([fac.id, it.id, null].sort());
    const plain = await (await poLinesRoute(apiRequest(cookie), idParams(purchaseOrderId))).json();
    expect(plain.lines.map((l: { categoryId: string | null }) => l.categoryId).sort()).toEqual([fac.id, it.id, null].sort());
  });

  it("recurring template lines carry the category to the requisition and on to the PO", async () => {
    const s = await seedOrg();
    const sw = await cat("Software and subscriptions", s.finance.id);
    await createOrderTemplate({
      name: "SaaS",
      requesterId: s.requester.id,
      supplierId: s.supplier.id,
      costCenterId: s.cc.id,
      cadence: "MONTHLY",
      nextRunDate: "2026-08-24",
      lines: [
        { description: "CRM", quantity: 1, unitPriceMinor: 4900, categoryId: sw.id },
        { description: "Misc", quantity: 1, unitPriceMinor: 100 },
      ],
    });
    await generateDueRequisitions("2026-08-24", s.manager.id);
    const [req] = await db.select().from(requisitions);
    const reqLines = await db.select().from(requisitionLines).where(eq(requisitionLines.requisitionId, req.id));
    expect(reqLines.map((l) => [l.description, l.categoryId]).sort()).toEqual([["CRM", sw.id], ["Misc", null]]);
    await db.update(requisitions).set({ status: "APPROVED" }).where(eq(requisitions.id, req.id));
    const { purchaseOrderId } = await createPurchaseOrder(req.id, s.manager.id);
    const lines = await db.select().from(poLines).where(eq(poLines.purchaseOrderId, purchaseOrderId));
    expect(lines.map((l) => [l.description, l.categoryId]).sort()).toEqual([["CRM", sw.id], ["Misc", null]]);
  });

  it("the order-templates route accepts categoryId and rejects an archived one", async () => {
    const s = await seedOrg();
    const sw = await cat("Software", s.finance.id);
    const gone = await cat("Gone", s.finance.id);
    await archiveCategory(gone.id, s.finance.id);
    const cookie = await sessionCookie("ADMIN");
    const body = (categoryId: string) => ({
      name: "T",
      supplierId: s.supplier.id,
      costCenterId: s.cc.id,
      cadence: "MONTHLY",
      lines: [{ description: "CRM", quantity: 1, unitPriceMinor: 1, categoryId }],
    });
    expect((await createTemplateRoute(apiRequest(cookie, "POST", body(gone.id)))).status).toBe(400);
    expect((await createTemplateRoute(apiRequest(cookie, "POST", body(sw.id)))).status).toBe(201);
  });

  it("the agent auto-approve path orders with the category on every PO line", async () => {
    const s = await seedOrg();
    const it = await cat("IT", s.finance.id);
    const [req] = await db
      .insert(requisitions)
      .values({ requesterId: s.manager.id, supplierId: s.supplier.id, costCenterId: s.cc.id })
      .returning();
    await db.insert(requisitionLines).values([
      { requisitionId: req.id, description: "A", quantity: 1, unitPriceMinor: 2000, categoryId: it.id },
      { requisitionId: req.id, description: "B", quantity: 1, unitPriceMinor: 1000, categoryId: null },
    ]);
    const { plaintext } = await createApiToken({
      name: "bot", userId: s.manager.id, kind: "agent", agentLabel: "Bot",
      scopes: ["requisitions:write", "purchase-orders:write"],
      autoApprove: { limitMinor: 10_000, dailyLimitMinor: 15_000, currency: "EUR" },
    });
    const token = (await verifyApiToken(plaintext))!.token;
    const result = await submitRequisition(req.id, s.manager.id, token);
    expect(result).toMatchObject({ status: "ORDERED", autoApproved: true });
    const lines = await db.select().from(poLines);
    expect(lines.map((l) => [l.description, l.categoryId]).sort()).toEqual([["A", it.id], ["B", null]]);
  });

  it("category create replays under the same Idempotency-Key for a token", async () => {
    const s = await seedOrg();
    const { plaintext } = await createApiToken({ name: "admin", userId: s.manager.id, scopes: ["categories:write"] });
    await db.update((await import("@/lib/db/schema")).users).set({ role: "ADMIN" }).where(eq((await import("@/lib/db/schema")).users.id, s.manager.id));
    const call = () =>
      createCategoryRoute(bearerRequest(plaintext, "POST", { name: "IT" }, "http://x/api/v1/categories", { "idempotency-key": "k1" }));
    expect((await call()).status).toBe(201);
    const second = await call();
    expect(second.status).toBe(201);
    expect(second.headers.get("idempotent-replay")).toBe("true");
    const { listCategories } = await import("@/lib/services/master-data/categories");
    expect(await listCategories()).toHaveLength(1);
  });

  it("a token held by a non-admin user cannot create categories even with categories:write", async () => {
    const s = await seedOrg();
    const { plaintext } = await createApiToken({ name: "m", userId: s.manager.id, scopes: ["categories:write"] });
    const res = await createCategoryRoute(bearerRequest(plaintext, "POST", { name: "IT" }, "http://x/api/v1/categories"));
    expect(res.status).toBe(403);
    expect(await db.select().from((await import("@/lib/db/schema")).categories)).toHaveLength(0);
  });
});
