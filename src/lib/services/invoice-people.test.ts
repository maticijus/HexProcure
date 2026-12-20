import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { eq, sql } from "drizzle-orm";
import { db, pool } from "@/lib/db";
import { approvals, invoices, users } from "@/lib/db/schema";
import { apiRequest, idParams, sessionCookie } from "@/lib/testing/api";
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
import { GET as getInvoiceRoute } from "@/app/api/v1/invoices/[id]/route";

beforeEach(truncateAll);
afterAll(() => pool.end());

type Org = Awaited<ReturnType<typeof seedOrg>>;

const noOrder = (s: Org, unitPriceMinor: number, number = "NP-1") => ({
  supplierId: s.supplier.id,
  number,
  currency: "EUR",
  issueDate: `${s.yearMonth}-15`,
  lines: [{ description: "Consulting", quantity: 1, unitPriceMinor, costCenterId: s.cc.id }],
});

/** 10 received at 1999, invoiced, matched. */
async function matchedOrderInvoice() {
  const s = await seedOrg();
  const req = await createRequisitionWithLine(s.requester.id, s.supplier.id, s.cc.id, 10, 1999);
  await submitRequisition(req.id, s.requester.id);
  const [approval] = await db.select().from(approvals);
  await decideApproval(approval.id, s.manager.id, "approve");
  const po = await createPurchaseOrder(req.id, s.manager.id);
  const [poLine] = (await db.execute(sql`SELECT id FROM po_lines WHERE purchase_order_id = ${po.purchaseOrderId}`)).rows as { id: string }[];
  await addReceipt(po.purchaseOrderId, [{ poLineId: poLine.id, quantityReceived: 10 }], s.requester.id);
  const invoice = await createInvoice(
    { supplierId: s.supplier.id, purchaseOrderId: po.purchaseOrderId, number: "INV-1", lines: [{ poLineId: poLine.id, quantity: 10, unitPriceMinor: 1999 }] },
    s.finance.id,
  );
  await matchInvoiceById(invoice.id, s.finance.id);
  return { s, poLineId: poLine.id, invoice };
}

const stored = async (id: string) => (await db.select().from(invoices).where(eq(invoices.id, id)))[0];


/** The person who enters a document cannot approve it, so the approver is a second FINANCE user. */
async function financeTwo() {
  const [row] = await db
    .insert(users)
    .values({ name: "Finn Finance", email: `finn-${crypto.randomUUID()}@hex.test`, role: "FINANCE" })
    .returning();
  return row;
}

describe("who entered and who approved", () => {
  it("an invoice stores who entered it", async () => {
    const s = await seedOrg();
    const invoice = await createInvoice(noOrder(s, 80_000), s.finance.id);
    expect(await stored(invoice.id)).toMatchObject({ createdByUserId: s.finance.id, approvedByUserId: null, closedAt: null });
  });

  it("an approved invoice stores who approved it", async () => {
    const { s, invoice } = await matchedOrderInvoice();
    expect(await stored(invoice.id)).toMatchObject({ createdByUserId: s.finance.id, approvedByUserId: null });
    const approver = await financeTwo();
    await approveInvoice(invoice.id, approver.id);
    expect(await stored(invoice.id)).toMatchObject({ status: "APPROVED", approvedByUserId: approver.id });
  });

  it("the last step of an invoice without an order stores the approver", async () => {
    const s = await seedOrg();
    const invoice = await createInvoice(noOrder(s, 50_000), s.finance.id);
    expect(await approveInvoice(invoice.id, s.manager.id)).toMatchObject({ status: "MATCHED", pendingSteps: 1 });
    expect(await stored(invoice.id)).toMatchObject({ status: "MATCHED", approvedByUserId: null });
    const [ada] = await db.insert(users).values({ name: "Ada Admin", email: `ada-${crypto.randomUUID()}@hex.test`, role: "ADMIN" }).returning();
    expect(await approveInvoice(invoice.id, ada.id)).toEqual({ status: "APPROVED" });
    expect(await stored(invoice.id)).toMatchObject({ status: "APPROVED", approvedByUserId: ada.id });
  });

  it("an approved credit note stores the approver", async () => {
    const { s, invoice } = await matchedOrderInvoice();
    await approveInvoice(invoice.id, (await financeTwo()).id);
    const note = await createInvoice(
      { kind: "CREDIT_NOTE", creditedInvoiceId: invoice.id, supplierId: s.supplier.id, number: "CN-1", lines: [{ poLineId: (await poLineOf(invoice.id)), quantity: 1, unitPriceMinor: 1999 }] },
      s.finance.id,
    );
    expect(await stored(note.id)).toMatchObject({ createdByUserId: s.finance.id, approvedByUserId: null });
    await matchInvoiceById(note.id, s.finance.id);
    const approver = await financeTwo();
    await approveInvoice(note.id, approver.id);
    expect(await stored(note.id)).toMatchObject({ status: "APPROVED", approvedByUserId: approver.id });
  });

  it("GET /invoices/:id names who entered and who approved", async () => {
    const { s, invoice } = await matchedOrderInvoice();
    const approver = await financeTwo();
    await approveInvoice(invoice.id, approver.id);
    const cookie = await sessionCookie("FINANCE");
    const res = await getInvoiceRoute(apiRequest(cookie), idParams(invoice.id));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.enteredBy).toEqual({ id: s.finance.id, name: s.finance.name });
    expect(body.approvedBy).toEqual({ id: approver.id, name: approver.name });
    expect(body).toMatchObject({ closedAt: null, closedBy: null, closeReason: null });
  });
});

async function poLineOf(invoiceId: string): Promise<string> {
  const rows = (await db.execute(sql`SELECT po_line_id FROM invoice_lines WHERE invoice_id = ${invoiceId}`)).rows as { po_line_id: string }[];
  return rows[0].po_line_id;
}
