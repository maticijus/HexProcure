import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import { db, pool } from "@/lib/db";
import { approvals, auditEvents, budgetReservations, integrationEvents, invoices, users } from "@/lib/db/schema";
import { createRequisitionWithLine, seedOrg, truncateAll } from "@/lib/testing/seed";
import {
  addReceipt,
  approveInvoice,
  createInvoice,
  createPurchaseOrder,
  decideApproval,
  matchInvoiceById,
  submitRequisition,
} from "@/lib/services/p2p";
import { rejectInvoice } from "@/lib/services/p2p/invoice-reject";
import { getPurchaseOrder } from "@/lib/services/reads";
import { accrualsReport } from "@/lib/services/accruals";

beforeEach(truncateAll);
afterAll(() => pool.end());

const user = async (role: "MANAGER" | "FINANCE" | "ADMIN" | "REQUESTER") =>
  (await db.insert(users).values({ name: role, email: `${role}-${crypto.randomUUID()}@hex.test`, role }).returning())[0];
const stored = async (id: string) => (await db.select().from(invoices).where(eq(invoices.id, id)))[0];

/** 10 received at 1999. Invoices are entered by FINANCE, so a reject or approve by another user follows the person rule. */
async function orderWith() {
  const s = await seedOrg();
  const req = await createRequisitionWithLine(s.requester.id, s.supplier.id, s.cc.id, 10, 1999);
  await submitRequisition(req.id, s.requester.id);
  const [approval] = await db.select().from(approvals);
  await decideApproval(approval.id, s.manager.id, "approve");
  const po = await createPurchaseOrder(req.id, s.manager.id);
  const [poLine] = (await db.execute(sql`SELECT id FROM po_lines WHERE purchase_order_id = ${po.purchaseOrderId}`)).rows as { id: string }[];
  await addReceipt(po.purchaseOrderId, [{ poLineId: poLine.id, quantityReceived: 10 }], s.requester.id);
  const enter = (number: string, quantity = 10) =>
    createInvoice(
      { supplierId: s.supplier.id, purchaseOrderId: po.purchaseOrderId, number, lines: [{ poLineId: poLine.id, quantity, unitPriceMinor: 1999 }] },
      s.finance.id,
    );
  return { s, orderId: po.purchaseOrderId, poLineId: poLine.id, enter };
}
const line = async (orderId: string) => (await getPurchaseOrder(orderId)).lines[0];

describe("rejecting an invoice with a purchase order", () => {
  it("an order invoice is rejected with a reason and stays in the audit log", async () => {
    const { s, enter } = await orderWith();
    const inv = await enter("INV-1");
    await matchInvoiceById(inv.id, s.finance.id);
    const admin = await user("ADMIN");
    expect(await rejectInvoice(inv.id, { reason: "  wrong price " }, admin.id)).toEqual({ status: "REJECTED" });
    expect(await stored(inv.id)).toMatchObject({ status: "REJECTED", closedByUserId: admin.id, closeReason: "wrong price" });
    const [event] = await db.select().from(auditEvents).where(and(eq(auditEvents.entityId, inv.id), eq(auditEvents.action, "REJECTED")));
    expect(event.payload).toMatchObject({ from: "MATCHED", to: "REJECTED", reason: "wrong price" });
    expect(await db.select().from(budgetReservations).where(eq(budgetReservations.invoiceId, inv.id))).toHaveLength(0);
    const events = await db.select().from(integrationEvents);
    expect(events.filter((e) => JSON.stringify(e.payload).includes(inv.id))).toHaveLength(0);
  });

  it("is refused for MANAGER and REQUESTER before the state is looked at, FINANCE rejects from PENDING and EXCEPTION", async () => {
    const { s, enter } = await orderWith();
    const pending = await enter("INV-P");
    await expect(rejectInvoice(pending.id, { reason: "no" }, s.manager.id)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(rejectInvoice(pending.id, { reason: "no" }, s.requester.id)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await rejectInvoice(pending.id, { reason: "pending one" }, s.finance.id);
    expect((await stored(pending.id)).status).toBe("REJECTED");
    await expect(rejectInvoice(pending.id, { reason: "again" }, s.finance.id)).rejects.toMatchObject({ code: "INVALID_STATE" });
    await expect(rejectInvoice(pending.id, { reason: "again" }, s.requester.id)).rejects.toMatchObject({ code: "FORBIDDEN" });
    const over = await enter("INV-X", 11);
    await matchInvoiceById(over.id, s.finance.id);
    expect((await stored(over.id)).status).toBe("EXCEPTION");
    await rejectInvoice(over.id, { reason: "over" }, s.finance.id);
    expect((await stored(over.id)).status).toBe("REJECTED");
  });

  it("a REQUESTER gets FORBIDDEN on an unknown id, as on a known one", async () => {
    const { s, enter } = await orderWith();
    const inv = await enter("INV-1");
    await expect(rejectInvoice(crypto.randomUUID(), { reason: "no" }, s.requester.id)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(rejectInvoice(inv.id, { reason: "no" }, s.requester.id)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(rejectInvoice(crypto.randomUUID(), { reason: "no" }, s.finance.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("invoiced quantity of the order line is back after a reject", async () => {
    const { s, orderId, enter } = await orderWith();
    const inv = await enter("INV-1");
    await matchInvoiceById(inv.id, s.finance.id);
    expect((await line(orderId)).quantityInvoiced).toBe(10);
    await rejectInvoice(inv.id, { reason: "wrong price" }, (await user("ADMIN")).id);
    expect((await line(orderId)).quantityInvoiced).toBe(0);
  });

  it("accruals do not count a rejected order invoice", async () => {
    const { s, enter } = await orderWith();
    const inv = await enter("INV-1");
    await matchInvoiceById(inv.id, s.finance.id);
    const before = (await accrualsReport({ groupBy: "supplier" })).totals[0]?.receivedNotInvoicedMinor ?? 0;
    await rejectInvoice(inv.id, { reason: "wrong price" }, (await user("ADMIN")).id);
    const after = (await accrualsReport({ groupBy: "supplier" })).totals[0]?.receivedNotInvoicedMinor ?? 0;
    expect(before).toBe(0);
    expect(after).toBe(19_990);
  });

  it("a second invoice for the full quantity matches after the first is rejected", async () => {
    const { s, enter } = await orderWith();
    const first = await enter("INV-1");
    await matchInvoiceById(first.id, s.finance.id);
    const second = await enter("INV-2");
    await matchInvoiceById(second.id, s.finance.id);
    expect((await stored(second.id)).status).toBe("EXCEPTION");
    await rejectInvoice(first.id, { reason: "entered twice" }, (await user("ADMIN")).id);
    await matchInvoiceById(second.id, s.finance.id);
    expect((await stored(second.id)).status).toBe("MATCHED");
  });

  it("reject and match of a sibling invoice started together leave the caps right", async () => {
    const { s, orderId, enter } = await orderWith();
    const first = await enter("INV-1");
    await matchInvoiceById(first.id, s.finance.id);
    const second = await enter("INV-2");
    const admin = await user("ADMIN");
    const [rejected, matched] = await Promise.allSettled([
      rejectInvoice(first.id, { reason: "entered twice" }, admin.id),
      matchInvoiceById(second.id, s.finance.id),
    ]);
    expect(rejected.status).toBe("fulfilled");
    expect(matched.status).toBe("fulfilled");
    expect((await stored(first.id)).status).toBe("REJECTED");
    expect((await line(orderId)).quantityInvoiced).toBeLessThanOrEqual(10);
    // whichever ran first, a later match sees the committed reject
    await matchInvoiceById(second.id, s.finance.id);
    expect((await stored(second.id)).status).toBe("MATCHED");
    expect((await line(orderId)).quantityInvoiced).toBe(10);
  });

  it("reject and approve of one order invoice started together: exactly one wins", async () => {
    const { s, enter } = await orderWith();
    const inv = await enter("INV-1");
    await matchInvoiceById(inv.id, s.finance.id);
    const admin = await user("ADMIN");
    const results = await Promise.allSettled([
      rejectInvoice(inv.id, { reason: "wrong price" }, admin.id),
      approveInvoice(inv.id, admin.id),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const status = (await stored(inv.id)).status;
    expect(["REJECTED", "APPROVED"]).toContain(status);
    expect(results[status === "REJECTED" ? 0 : 1].status).toBe("fulfilled");
  });
});
