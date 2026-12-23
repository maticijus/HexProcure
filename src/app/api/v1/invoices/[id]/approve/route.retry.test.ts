import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import { db, pool } from "@/lib/db";
import { approvals, auditEvents, integrationEvents, invoices, poLines, users } from "@/lib/db/schema";
import { seedOrg, createRequisitionWithLine, truncateAll } from "@/lib/testing/seed";
import { addReceipt, createInvoice, createPurchaseOrder, decideApproval, matchInvoiceById, submitRequisition } from "@/lib/services/p2p";

const { getActor } = vi.hoisted(() => ({ getActor: vi.fn() }));
vi.mock("@/lib/api/helpers", async (orig) => ({ ...(await orig<object>()), getActor }));
const { POST } = await import("./route");

beforeEach(truncateAll);
afterAll(() => pool.end());

async function matchedInvoice() {
  const s = await seedOrg();
  const req = await createRequisitionWithLine(s.requester.id, s.supplier.id, s.cc.id, 10, 1999);
  await submitRequisition(req.id, s.requester.id);
  const [approval] = await db.select().from(approvals);
  await decideApproval(approval.id, s.manager.id, "approve");
  const po = await createPurchaseOrder(req.id, s.manager.id);
  const [line] = await db.select().from(poLines).where(eq(poLines.purchaseOrderId, po.purchaseOrderId));
  await addReceipt(po.purchaseOrderId, [{ poLineId: line.id, quantityReceived: 10 }], s.requester.id);
  const [admin] = await db.insert(users).values({ name: "Ada", email: "ada@hex.test", role: "ADMIN" }).returning();
  const invoice = await createInvoice(
    { supplierId: s.supplier.id, purchaseOrderId: po.purchaseOrderId, number: "RT-1", lines: [{ poLineId: line.id, quantity: 10, unitPriceMinor: 1999 }] },
    admin.id,
  );
  await matchInvoiceById(invoice.id, s.finance.id);
  return { s, id: invoice.id };
}

describe("approve route after 40P01", () => {
  it("runs the approval once more: one result, one audit row, one event", async () => {
    const { s, id } = await matchedInvoice();
    getActor.mockResolvedValue({ id: s.finance.id, role: "FINANCE", token: null });
    const real = db.transaction.bind(db);
    const spy = vi.spyOn(db, "transaction").mockImplementationOnce((run, config) =>
      real(async (tx) => {
        const result = await run(tx);
        await tx.execute(sql`DO $$ BEGIN RAISE EXCEPTION 'deadlock' USING ERRCODE = '40P01'; END $$`);
        return result;
      }, config),
    );
    try {
      const res = await POST(new Request("http://x", { method: "POST" }), { params: Promise.resolve({ id }) });
      expect(res.status).toBe(200);
      expect(spy).toHaveBeenCalledTimes(2);
    } finally {
      spy.mockRestore();
    }
    expect((await db.select().from(invoices).where(eq(invoices.id, id)))[0].status).toBe("APPROVED");
    const audit = await db.select().from(auditEvents).where(and(eq(auditEvents.entityId, id), eq(auditEvents.action, "APPROVED")));
    expect(audit).toHaveLength(1);
    const events = await db.select().from(integrationEvents).where(eq(integrationEvents.eventType, "INVOICE_APPROVED"));
    expect(events).toHaveLength(1);
  });
});
