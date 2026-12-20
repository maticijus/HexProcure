import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import { db, pool } from "@/lib/db";
import { approvals, auditEvents, invoices, users } from "@/lib/db/schema";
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
import { runWithToken, type TokenAttribution } from "@/lib/services/actor-context";

beforeEach(truncateAll);
afterAll(() => pool.end());

const user = async (role: "FINANCE" | "ADMIN", name: string = role) => {
  const [row] = await db.insert(users).values({ name, email: `${name}-${crypto.randomUUID()}@hex.test`, role }).returning();
  return row;
};

/** An order with 10 received at 1999. The invoice is entered by `enteredBy` (default Fiona) and matched. */
async function matchedOrderInvoice(enteredBy?: string, token: TokenAttribution | null = null) {
  const s = await seedOrg();
  const req = await createRequisitionWithLine(s.requester.id, s.supplier.id, s.cc.id, 10, 1999);
  await submitRequisition(req.id, s.requester.id);
  const [approval] = await db.select().from(approvals);
  await decideApproval(approval.id, s.manager.id, "approve");
  const po = await createPurchaseOrder(req.id, s.manager.id);
  const [poLine] = (await db.execute(sql`SELECT id FROM po_lines WHERE purchase_order_id = ${po.purchaseOrderId}`)).rows as { id: string }[];
  await addReceipt(po.purchaseOrderId, [{ poLineId: poLine.id, quantityReceived: 10 }], s.requester.id);
  const entered = enteredBy ?? s.finance.id;
  const invoice = await runWithToken(token, () =>
    createInvoice(
      {
        supplierId: s.supplier.id,
        purchaseOrderId: po.purchaseOrderId,
        number: "INV-2P",
        lines: [{ poLineId: poLine.id, quantity: 10, unitPriceMinor: 1999 }],
      },
      entered,
    ),
  );
  await matchInvoiceById(invoice.id, entered);
  return { s, invoice, poLineId: poLine.id, orderId: po.purchaseOrderId };
}

const status = async (id: string) => (await db.select().from(invoices).where(eq(invoices.id, id)))[0].status;
const NONE = ". No other active user holds the role FINANCE or ADMIN: add one to approve this invoice";

describe("the second person on an invoice with an order", () => {
  it("the person who entered an order invoice cannot approve it", async () => {
    const { s, invoice } = await matchedOrderInvoice();
    const other = await user("FINANCE");
    await expect(approveInvoice(invoice.id, s.finance.id)).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: "The person who entered an invoice cannot approve it",
    });
    expect(await status(invoice.id)).toBe("MATCHED");
    expect(await approveInvoice(invoice.id, other.id)).toEqual({ status: "APPROVED" });
  });

  it("the person who entered a credit note cannot approve it", async () => {
    const { s, invoice, poLineId } = await matchedOrderInvoice();
    const other = await user("FINANCE");
    await approveInvoice(invoice.id, other.id);
    const note = await createInvoice(
      { kind: "CREDIT_NOTE", creditedInvoiceId: invoice.id, supplierId: s.supplier.id, number: "CN-2P", lines: [{ poLineId, quantity: 1, unitPriceMinor: 1999 }] },
      s.finance.id,
    );
    await matchInvoiceById(note.id, s.finance.id);
    await expect(approveInvoice(note.id, s.finance.id)).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: "The person who entered a credit note cannot approve it",
    });
    expect(await status(note.id)).toBe("MATCHED");
    expect(await approveInvoice(note.id, other.id)).toEqual({ status: "APPROVED" });
  });

  it("an ADMIN who entered it cannot approve it", async () => {
    const ada = await user("ADMIN");
    const { invoice } = await matchedOrderInvoice(ada.id);
    await expect(approveInvoice(invoice.id, ada.id)).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: expect.stringContaining("The person who entered an invoice cannot approve it"),
    });
    expect(await status(invoice.id)).toBe("MATCHED");
  });

  it("the refusal names FINANCE or ADMIN when nobody else can approve", async () => {
    const { s, invoice } = await matchedOrderInvoice();
    await expect(approveInvoice(invoice.id, s.finance.id)).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: `The person who entered an invoice cannot approve it${NONE}`,
    });
    await user("ADMIN");
    await expect(approveInvoice(invoice.id, s.finance.id)).rejects.toMatchObject({
      message: "The person who entered an invoice cannot approve it",
    });
  });

  it("an invoice with no recorded creator is approved and the audit row says so", async () => {
    const { s, invoice } = await matchedOrderInvoice();
    await db.update(invoices).set({ createdByUserId: null }).where(eq(invoices.id, invoice.id));
    expect(await approveInvoice(invoice.id, s.finance.id)).toEqual({ status: "APPROVED" });
    const [row] = await db
      .select()
      .from(auditEvents)
      .where(and(eq(auditEvents.entityId, invoice.id), eq(auditEvents.action, "APPROVED")));
    expect(row.payload).toMatchObject({ enteredByUnknown: true });
  });

  it("an invoice with a recorded creator carries no enteredByUnknown flag", async () => {
    const { invoice } = await matchedOrderInvoice();
    await approveInvoice(invoice.id, (await user("FINANCE")).id);
    const [row] = await db
      .select()
      .from(auditEvents)
      .where(and(eq(auditEvents.entityId, invoice.id), eq(auditEvents.action, "APPROVED")));
    expect(row.payload ?? {}).not.toHaveProperty("enteredByUnknown");
  });

  it("an invoice entered with a token cannot be approved by the token owner", async () => {
    const token = { id: crypto.randomUUID(), kind: "AGENT", label: "bot" };
    const owner = await user("FINANCE", "owner");
    const { invoice } = await matchedOrderInvoice(owner.id, token);
    await user("FINANCE");
    await expect(approveInvoice(invoice.id, owner.id)).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: "The person who entered an invoice cannot approve it",
    });
    const [row] = await db.select().from(invoices).where(eq(invoices.id, invoice.id));
    expect(row.createdByUserId).toBe(owner.id);
  });
});
