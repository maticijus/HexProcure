import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { eq } from "drizzle-orm";
import { db, pool } from "@/lib/db";
import { approvals, integrationEvents, poLines } from "@/lib/db/schema";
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
import { getInvoice, listInvoices, parseListQuery } from "@/lib/services/reads";

beforeEach(truncateAll);
afterAll(() => pool.end());

/** One PO with a 10 x 1999 goods line, received in full. */
async function receivedPo() {
  const s = await seedOrg();
  const req = await createRequisitionWithLine(s.requester.id, s.supplier.id, s.cc.id, 10, 1999);
  await submitRequisition(req.id, s.requester.id);
  for (const a of await db.select().from(approvals)) {
    await decideApproval(a.id, a.approverRole === "FINANCE" ? s.finance.id : s.manager.id, "approve");
  }
  const po = await createPurchaseOrder(req.id, s.manager.id);
  const [poLine] = await db.select().from(poLines).where(eq(poLines.purchaseOrderId, po.purchaseOrderId));
  await addReceipt(po.purchaseOrderId, [{ poLineId: poLine.id, quantityReceived: 10 }], s.requester.id);
  return { s, poId: po.purchaseOrderId, poLine };
}

describe("one net basis for reads and the approve payload", () => {
  it("a goods line that carries an amount shows the billing net, tax and gross on reads", async () => {
    const { s, poId, poLine } = await receivedPo();
    const inv = await createInvoice(
      {
        supplierId: s.supplier.id,
        purchaseOrderId: poId,
        number: "NB-1",
        lines: [{ poLineId: poLine.id, quantity: 10, unitPriceMinor: 1999, amountMinor: 5, taxRateBps: 1000 }],
      },
      s.finance.id,
    );
    await matchInvoiceById(inv.id, s.finance.id);
    await approveInvoice(inv.id, s.finance.id);
    const [event] = await db.select().from(integrationEvents).where(eq(integrationEvents.eventType, "INVOICE_APPROVED"));
    const p = event.payload as { totalMinor: number; taxMinor: number; grossMinor: number };
    const detail = await getInvoice(inv.id);
    const [listed] = await listInvoices(parseListQuery("http://x/i", "invoice"));
    for (const read of [detail, listed]) {
      expect(read.totalMinor).toBe(p.totalMinor);
      expect(read.taxMinor).toBe(p.taxMinor);
      expect(read.grossMinor).toBe(p.grossMinor);
    }
    expect(detail.lines[0].lineTotalMinor).toBe(19990);
  });
});
