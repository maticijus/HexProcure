import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { eq, sql } from "drizzle-orm";
import { db, pool } from "@/lib/db";
import { approvals, invoices, users } from "@/lib/db/schema";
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

beforeEach(truncateAll);
afterAll(() => pool.end());

type Org = Awaited<ReturnType<typeof seedOrg>>;

const noOrder = (s: Org, number = "NP-1") => ({
  supplierId: s.supplier.id,
  number,
  currency: "EUR",
  issueDate: `${s.yearMonth}-15`,
  lines: [{ description: "Consulting", quantity: 1, unitPriceMinor: 80_000, costCenterId: s.cc.id }],
});

/** An order invoice for 10 at 1999: received, entered, not yet matched. */
async function pendingOrderInvoice() {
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
  return { s, poLineId: poLine.id, invoice };
}

/** No route sets these in this lane, so a test writes the closed state itself. */
const close = (id: string, status: "REJECTED" | "VOIDED", closedByUserId: string) =>
  db.update(invoices).set({ status, closedAt: new Date(), closedByUserId, closeReason: "test" }).where(eq(invoices.id, id));

const statusOf = async (id: string) => (await db.select().from(invoices).where(eq(invoices.id, id)))[0].status;

async function constraintOf(run: () => Promise<unknown>): Promise<string | undefined> {
  try {
    await run();
  } catch (error) {
    const e = error as { constraint?: string; cause?: { constraint?: string } };
    return e.cause?.constraint ?? e.constraint;
  }
  return undefined;
}


/** The person who enters a document cannot approve it, so the approver is a second FINANCE user. */
async function financeTwo() {
  const [row] = await db
    .insert(users)
    .values({ name: "Finn Finance", email: `finn-${crypto.randomUUID()}@hex.test`, role: "FINANCE" })
    .returning();
  return row;
}

describe("a closed document stays closed", () => {
  it("a match does not reopen a rejected invoice", async () => {
    const { s, invoice } = await pendingOrderInvoice();
    await close(invoice.id, "REJECTED", s.finance.id);
    await expect(matchInvoiceById(invoice.id, s.finance.id)).rejects.toMatchObject({ code: "INVALID_STATE" });
    expect(await statusOf(invoice.id)).toBe("REJECTED");
  });

  it("a match does not reopen a voided credit note", async () => {
    const { s, poLineId, invoice } = await pendingOrderInvoice();
    await matchInvoiceById(invoice.id, s.finance.id);
    await approveInvoice(invoice.id, (await financeTwo()).id);
    const note = await createInvoice(
      { kind: "CREDIT_NOTE", creditedInvoiceId: invoice.id, supplierId: s.supplier.id, number: "CN-1", lines: [{ poLineId, quantity: 1, unitPriceMinor: 1999 }] },
      s.finance.id,
    );
    await close(note.id, "VOIDED", s.finance.id);
    await expect(matchInvoiceById(note.id, s.finance.id)).rejects.toMatchObject({ code: "INVALID_STATE" });
    expect(await statusOf(note.id)).toBe("VOIDED");
  });

  it("approve refuses a rejected invoice", async () => {
    const { s, invoice } = await pendingOrderInvoice();
    await matchInvoiceById(invoice.id, s.finance.id);
    const open = await createInvoice(noOrder(s), s.finance.id);
    for (const [id, status] of [[invoice.id, "REJECTED"], [open.id, "VOIDED"]] as const) {
      await close(id, status, s.finance.id);
      await expect(approveInvoice(id, s.finance.id)).rejects.toMatchObject({ code: "INVALID_STATE" });
      expect(await statusOf(id)).toBe(status);
    }
  });
});

describe("closed columns in the database", () => {
  it("the database refuses REJECTED without the closed columns", async () => {
    const s = await seedOrg();
    const invoice = await createInvoice(noOrder(s), s.finance.id);
    for (const status of ["REJECTED", "VOIDED"] as const) {
      expect(await constraintOf(() => db.update(invoices).set({ status }).where(eq(invoices.id, invoice.id)))).toBe("invoices_closed_check");
    }
    // The three closed columns are set together or not at all.
    const partial = { status: "REJECTED" as const, closedAt: new Date() };
    expect(await constraintOf(() => db.update(invoices).set(partial).where(eq(invoices.id, invoice.id)))).toBe("invoices_closed_check");
  });

  it("the database refuses closed columns on an open invoice", async () => {
    const s = await seedOrg();
    const invoice = await createInvoice(noOrder(s), s.finance.id);
    const set = { closedAt: new Date(), closedByUserId: s.finance.id, closeReason: "test" };
    expect(await constraintOf(() => db.update(invoices).set(set).where(eq(invoices.id, invoice.id)))).toBe("invoices_closed_check");
    expect(await statusOf(invoice.id)).toBe("MATCHED");
  });
});

describe("a supplier number", () => {
  it("a supplier number is free again after a reject", async () => {
    const s = await seedOrg();
    const first = await createInvoice(noOrder(s), s.finance.id);
    await close(first.id, "REJECTED", s.finance.id);
    const again = await createInvoice(noOrder(s), s.finance.id);
    expect(again.id).not.toBe(first.id);
    expect(await db.select().from(invoices).where(eq(invoices.number, "NP-1"))).toHaveLength(2);
  });

  it("two open invoices of one supplier cannot share a number", async () => {
    const s = await seedOrg();
    await createInvoice(noOrder(s), s.finance.id);
    await expect(createInvoice(noOrder(s), s.finance.id)).rejects.toMatchObject({
      code: "INVALID_STATE",
      message: "Invoice number already exists for this supplier",
    });
    expect(await db.select().from(invoices)).toHaveLength(1);
  });
});
