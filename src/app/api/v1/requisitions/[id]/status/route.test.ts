import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { eq } from "drizzle-orm";
import { db, pool } from "@/lib/db";
import { poLines } from "@/lib/db/schema";
import { seedOrg, truncateAll, createRequisitionWithLine } from "@/lib/testing/seed";
import { apiRequest, bearerRequest, idParams, sessionCookie } from "@/lib/testing/api";
import { createApiToken, verifyApiToken } from "@/lib/services/api-tokens";
import { addReceipt, createInvoice, matchInvoiceById, submitRequisition } from "@/lib/services/p2p";
import { GET } from "./route";

beforeEach(async () => {
  await truncateAll();
});
afterAll(async () => {
  await pool.end();
});

type Org = Awaited<ReturnType<typeof seedOrg>>;

async function agent(s: Org, scopes = ["requisitions:read", "requisitions:write", "purchase-orders:write", "purchase-orders:read", "invoices:read"]) {
  const { plaintext } = await createApiToken({
    name: "bot", userId: s.manager.id, kind: "agent", agentLabel: "Buyer Bot", scopes,
    autoApprove: { limitMinor: 10_000, dailyLimitMinor: 15_000, currency: "EUR" },
  });
  return { plaintext, ctx: (await verifyApiToken(plaintext))!.token };
}

const status = (plaintext: string, id: string) =>
  GET(bearerRequest(plaintext, "GET", undefined, `http://x/api/v1/requisitions/${id}/status`), idParams(id));

const statusAsSession = async (cookie: string, id: string) =>
  (await GET(apiRequest(cookie, "GET", undefined, `http://x/api/v1/requisitions/${id}/status`), idParams(id))).json();

describe("GET /requisitions/:id/status", () => {
  it("a draft says SUBMIT and shows whether it fits the budget", async () => {
    const s = await seedOrg();
    const { plaintext } = await agent(s);
    const r = await createRequisitionWithLine(s.manager.id, s.supplier.id, s.cc.id, 2, 4_000);
    const body = await (await status(plaintext, r.id)).json();
    expect(body).toMatchObject({
      requisitionId: r.id,
      status: "DRAFT",
      nextAction: "SUBMIT",
      totalMinor: 8_000,
      currency: "EUR",
      pendingApproval: null,
      purchaseOrder: null,
      receipts: [],
      invoices: [],
      budget: { budgetBlocked: false },
    });
    expect(JSON.stringify(body.budget)).not.toMatch(/Minor/);
  });

  it("a submitted requisition names the approver role blocking it and since when", async () => {
    const s = await seedOrg();
    const { plaintext, ctx } = await agent(s);
    const r = await createRequisitionWithLine(s.manager.id, s.supplier.id, s.cc.id, 1, 30_000);
    await submitRequisition(r.id, s.manager.id, ctx);
    const body = await (await status(plaintext, r.id)).json();
    expect(body).toMatchObject({ status: "SUBMITTED", nextAction: "WAIT_FOR_APPROVAL", pendingApproval: { approverRole: "MANAGER", sequence: 0 } });
    expect(new Date(body.pendingApproval.since).getTime()).toBeGreaterThan(Date.now() - 60_000);
    expect(body.budget).toEqual({ budgetBlocked: false });
  });

  it("follows an auto-approved order through receipt and an invoice exception", async () => {
    const s = await seedOrg();
    const { plaintext, ctx } = await agent(s);
    const r = await createRequisitionWithLine(s.manager.id, s.supplier.id, s.cc.id, 2, 2_000);
    await submitRequisition(r.id, s.manager.id, ctx);

    let body = await (await status(plaintext, r.id)).json();
    expect(body).toMatchObject({ status: "ORDERED", nextAction: "RECEIVE_GOODS", pendingApproval: null, budget: { budgetBlocked: false } });
    expect(body.purchaseOrder).toMatchObject({ status: "OPEN" });
    const poId = body.purchaseOrder.id as string;
    const [line] = await db.select().from(poLines).where(eq(poLines.purchaseOrderId, poId));

    await addReceipt(poId, [{ poLineId: line.id, quantityReceived: 2 }], s.manager.id);
    body = await (await status(plaintext, r.id)).json();
    expect(body).toMatchObject({ nextAction: "WAIT_FOR_INVOICE", purchaseOrder: { status: "CLOSED" } });
    expect(body.receipts).toHaveLength(1);
    expect(body.receipts[0]).toMatchObject({ quantityReceived: 2 });

    const inv = await createInvoice(
      { supplierId: s.supplier.id, purchaseOrderId: poId, number: "INV-1", lines: [{ poLineId: line.id, quantity: 2, unitPriceMinor: 9_999 }] },
      s.manager.id,
    );
    await matchInvoiceById(inv.id, s.manager.id);
    body = await (await status(plaintext, r.id)).json();
    expect(body.nextAction).toBe("RESOLVE_INVOICE_EXCEPTION");
    expect(body.invoices).toMatchObject([{ id: inv.id, number: "INV-1", status: "EXCEPTION", exceptionCount: expect.any(Number) }]);
    expect(body.invoices[0].exceptionCount).toBeGreaterThan(0);
  });

  it("answers 400 for a malformed id, 404 for an unknown one and 403 without requisitions:read", async () => {
    const s = await seedOrg();
    const { plaintext } = await agent(s);
    expect((await status(plaintext, "nope")).status).toBe(400);
    expect((await status(plaintext, crypto.randomUUID())).status).toBe(404);
    const writeOnly = await agent(s, ["requisitions:write"]);
    const r = await createRequisitionWithLine(s.manager.id, s.supplier.id, s.cc.id, 1, 100);
    const res = await status(writeOnly.plaintext, r.id);
    expect(res.status).toBe(403);
    expect((await res.json()).error.message).toContain("requisitions:read");
  });

  it("a session user sees the budget figures", async () => {
    const s = await seedOrg();
    const cookie = await sessionCookie("MANAGER");
    const r = await createRequisitionWithLine(s.manager.id, s.supplier.id, s.cc.id, 2, 4_000);
    expect((await statusAsSession(cookie, r.id)).budget).toMatchObject({ yearMonth: s.yearMonth, budgetedMinor: 1_000_000, reservedMinor: 0, remainingMinor: 1_000_000, fitsRequisition: true });
  });

  it("flags a budget that blocks the requisition without giving the figures to a token", async () => {
    const s = await seedOrg();
    const { plaintext } = await agent(s);
    const r = await createRequisitionWithLine(s.manager.id, s.supplier.id, s.cc.id, 1, 2_000_000);
    const body = await (await status(plaintext, r.id)).json();
    expect(body.budget).toEqual({ budgetBlocked: true });
  });

  it("hides what the token has no read scope for, marks it, and still computes next_action from full data", async () => {
    const s = await seedOrg();
    const full = await agent(s);
    const narrow = await agent(s, ["requisitions:read", "requisitions:write", "purchase-orders:write"]);
    const r = await createRequisitionWithLine(s.manager.id, s.supplier.id, s.cc.id, 2, 2_000);
    await submitRequisition(r.id, s.manager.id, (await verifyApiToken(full.plaintext))!.token);
    const body = await (await status(narrow.plaintext, r.id)).json();
    expect(body).toMatchObject({ status: "ORDERED", nextAction: "RECEIVE_GOODS", purchaseOrder: "not_permitted", receipts: "not_permitted", invoices: "not_permitted", budget: { budgetBlocked: false } });
    const open = await (await status(full.plaintext, r.id)).json();
    expect(open.purchaseOrder).toMatchObject({ status: "OPEN" });
    const poOnly = await agent(s, ["requisitions:read", "purchase-orders:read"]);
    expect(await (await status(poOnly.plaintext, r.id)).json()).toMatchObject({ purchaseOrder: { status: "OPEN" }, receipts: [], invoices: "not_permitted" });
  });

  it("is open to any authenticated actor, exactly like GET /requisitions/:id", async () => {
    const s = await seedOrg();
    const r = await createRequisitionWithLine(s.manager.id, s.supplier.id, s.cc.id, 1, 100);
    const requester = await sessionCookie("REQUESTER");
    expect((await GET(apiRequest(requester, "GET", undefined, `http://x/api/v1/requisitions/${r.id}/status`), idParams(r.id))).status).toBe(200);
    const { GET: getOne } = await import("../route");
    expect((await getOne(apiRequest(requester, "GET", undefined, `http://x/api/v1/requisitions/${r.id}`), idParams(r.id))).status).toBe(200);
    const { plaintext } = await agent(s, ["requisitions:read"]);
    expect((await getOne(bearerRequest(plaintext, "GET", undefined, `http://x/api/v1/requisitions/${r.id}`), idParams(r.id))).status).toBe(200);
    expect((await status(plaintext, r.id)).status).toBe(200);
  });
});
