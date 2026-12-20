import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { eq, sql } from "drizzle-orm";
import pg from "pg";
import { db, pool } from "@/lib/db";
import {
  budgets,
  approvals,
  invoices,
  users,
  integrationEvents as integrationEventsTable,
} from "@/lib/db/schema";
import { seedOrg, createRequisitionWithLine, truncateAll } from "@/lib/testing/seed";

import {
  submitRequisition,
  decideApproval,
  createPurchaseOrder,
  cancelPurchaseOrder,
  addReceipt,
  createInvoice,
  matchInvoiceById,
  approveInvoice,
  DomainError,
} from "@/lib/services/p2p";

beforeEach(async () => {
  await truncateAll();
});


/** The person who enters a document cannot approve it, so the approver is a second FINANCE user. */
async function financeTwo() {
  const [row] = await db
    .insert(users)
    .values({ name: "Finn Finance", email: `finn-${crypto.randomUUID()}@hex.test`, role: "FINANCE" })
    .returning();
  return row;
}

describe("createInvoice", () => {
  async function openPoWithLine() {
    const s = await seedOrg();
    const req = await createRequisitionWithLine(s.requester.id, s.supplier.id, s.cc.id, 10, 1999);
    await submitRequisition(req.id, s.requester.id);
    const [approval] = await db.select().from(approvals);
    await decideApproval(approval.id, s.manager.id, "approve");
    const po = await createPurchaseOrder(req.id, s.manager.id);
    const [poLine] = (
      await db.execute(sql`SELECT id FROM po_lines WHERE purchase_order_id = ${po.purchaseOrderId}`)
    ).rows as { id: string }[];
    return { s, po, poLine };
  }

  it("creates a PENDING invoice with lines against an existing PO", async () => {
    const { s, po, poLine } = await openPoWithLine();

    const inv = await createInvoice(
      {
        supplierId: s.supplier.id,
        purchaseOrderId: po.purchaseOrderId,
        number: "INV-100",
        lines: [{ poLineId: poLine.id, quantity: 10, unitPriceMinor: 1999 }],
      },
      s.finance.id,
    );
    expect(inv.status).toBe("PENDING");

    const rows = await db.execute(sql`
      SELECT i.number, l.po_line_id, l.quantity, l.unit_price_minor
      FROM invoices i JOIN invoice_lines l ON l.invoice_id = i.id
      WHERE i.id = ${inv.id}
    `);
    expect(rows.rows).toHaveLength(1);
    expect(rows.rows[0]).toMatchObject({
      number: "INV-100",
      po_line_id: poLine.id,
      quantity: 10,
      unit_price_minor: 1999,
    });
  });

  it("rejects supplier mismatch, unknown PO line, and duplicate number", async () => {
    const { s, po, poLine } = await openPoWithLine();

    await expect(
      createInvoice(
        {
          supplierId: crypto.randomUUID(),
          purchaseOrderId: po.purchaseOrderId,
          number: "INV-X1",
          lines: [{ poLineId: poLine.id, quantity: 1, unitPriceMinor: 1999 }],
        },
        s.finance.id,
      ),
    ).rejects.toMatchObject({ code: "VALIDATION" });

    await expect(
      createInvoice(
        {
          supplierId: s.supplier.id,
          purchaseOrderId: po.purchaseOrderId,
          number: "INV-X2",
          lines: [{ poLineId: crypto.randomUUID(), quantity: 1, unitPriceMinor: 1999 }],
        },
        s.finance.id,
      ),
    ).rejects.toMatchObject({ code: "VALIDATION" });

    await createInvoice(
      {
        supplierId: s.supplier.id,
        purchaseOrderId: po.purchaseOrderId,
        number: "INV-DUP",
        lines: [{ quantity: 1, unitPriceMinor: 1999 }],
      },
      s.finance.id,
    );
    await expect(
      createInvoice(
        {
          supplierId: s.supplier.id,
          purchaseOrderId: po.purchaseOrderId,
          number: "INV-DUP",
          lines: [{ quantity: 1, unitPriceMinor: 1999 }],
        },
        s.finance.id,
      ),
    ).rejects.toMatchObject({ code: "INVALID_STATE" });
  });
});

describe("P2P happy path", () => {
  it("walks requisition → approval → PO → receipt → invoice MATCHED → APPROVED", async () => {
    const s = await seedOrg();

    const req = await createRequisitionWithLine(
      s.requester.id,
      s.supplier.id,
      s.cc.id,
      10,
      1999,
    );

    const submitted = await submitRequisition(req.id, s.requester.id);
    expect(submitted.steps).toBe(1);
    expect(submitted.totalMinor).toBe(19990);

    const approvalRows = await db.select().from(approvals);
    expect(approvalRows[0].approverRole).toBe("MANAGER");

    const decided = await decideApproval(approvalRows[0].id, s.manager.id, "approve");
    expect(decided.requisitionStatus).toBe("APPROVED");

    const po = await createPurchaseOrder(req.id, s.manager.id);
    expect(po.totalMinor).toBe(19990);

    const [poLine] = (
      await db.execute(sql`SELECT id FROM po_lines WHERE purchase_order_id = ${po.purchaseOrderId}`)
    ).rows as { id: string }[];

    await addReceipt(po.purchaseOrderId, [{ poLineId: poLine.id, quantityReceived: 10 }], s.requester.id);

    const [invoice] = await db
      .insert(invoices)
      .values({
        supplierId: s.supplier.id,
        purchaseOrderId: po.purchaseOrderId,
        currency: "EUR",
        number: "INV-001",
        status: "PENDING",
      })
      .returning();
    const { invoiceLines } = await import("@/lib/db/schema");
    await db.insert(invoiceLines).values({
      invoiceId: invoice.id,
      poLineId: poLine.id,
      quantity: 10,
      unitPriceMinor: 1999,
    });

    const matched = await matchInvoiceById(invoice.id, s.finance.id);
    expect(matched.status).toBe("MATCHED");

    const approved = await approveInvoice(invoice.id, (await financeTwo()).id);
    expect(approved.status).toBe("APPROVED");
  });
});

describe("budget guard at PO time", () => {
  it("rejects PO creation exceeding remaining budget with BUDGET_EXCEEDED", async () => {
    const s = await seedOrg();
    await db
      .update(budgets)
      .set({ budgetedMinor: 10000 })
      .where(eq(budgets.id, s.budget.id));

    const req = await createRequisitionWithLine(
      s.requester.id,
      s.supplier.id,
      s.cc.id,
      10,
      5000,
    );
    await submitRequisition(req.id, s.requester.id);
    const approvalsForReq = await db
      .select()
      .from(approvals)
      .where(eq(approvals.requisitionId, req.id));
    for (const a of approvalsForReq) {
      const decider = a.approverRole === "FINANCE" ? s.finance : s.manager;
      await decideApproval(a.id, decider.id, "approve");
    }

    await expect(createPurchaseOrder(req.id, s.manager.id)).rejects.toMatchObject({
      code: "BUDGET_EXCEEDED",
    });
  });
});

describe("authorization and state guards", () => {
  it("forbids a MANAGER deciding a FINANCE step", async () => {
    const s = await seedOrg();
    const req = await createRequisitionWithLine(
      s.requester.id,
      s.supplier.id,
      s.cc.id,
      1000,
      1999,
    );
    await submitRequisition(req.id, s.requester.id);
    const [approval] = await db.select().from(approvals);
    expect(approval.approverRole).toBe("FINANCE");
    await expect(
      decideApproval(approval.id, s.manager.id, "approve"),
    ).rejects.toBeInstanceOf(DomainError);
  });

  it("refuses to approve an EXCEPTION invoice", async () => {
    const s = await seedOrg();
    const req = await createRequisitionWithLine(
      s.requester.id,
      s.supplier.id,
      s.cc.id,
      10,
      1999,
    );
    await submitRequisition(req.id, s.requester.id);
    const [approval] = await db.select().from(approvals);
    await decideApproval(approval.id, s.manager.id, "approve");
    const poResult = await createPurchaseOrder(req.id, s.manager.id);

    const [invoice] = await db
      .insert(invoices)
      .values({
        supplierId: s.supplier.id,
        purchaseOrderId: poResult.purchaseOrderId,
        currency: "EUR",
        number: "INV-BAD",
      })
      .returning();
    const { invoiceLines } = await import("@/lib/db/schema");
    await db.insert(invoiceLines).values({
      invoiceId: invoice.id,
      poLineId: null,
      quantity: 5,
      unitPriceMinor: 99999,
    });

    const result = await matchInvoiceById(invoice.id, s.finance.id);
    expect(result.status).toBe("EXCEPTION");
    await expect(approveInvoice(invoice.id, s.finance.id)).rejects.toMatchObject({
      code: "INVALID_STATE",
    });
  });

  it("cancelling a PO releases its budget reservation", async () => {
    const s = await seedOrg();
    await db.update(budgets).set({ budgetedMinor: 30000 }).where(eq(budgets.id, s.budget.id));
    const req = await createRequisitionWithLine(s.requester.id, s.supplier.id, s.cc.id, 10, 2500);
    await submitRequisition(req.id, s.requester.id);
    const [approval] = await db.select().from(approvals);
    await decideApproval(approval.id, s.manager.id, "approve");
    const po = await createPurchaseOrder(req.id, s.manager.id);

    const req2 = await createRequisitionWithLine(s.requester.id, s.supplier.id, s.cc.id, 3, 2500);
    await submitRequisition(req2.id, s.requester.id);
    const allApprovals = await db.select().from(approvals).orderBy(approvals.sequence);
    const second = allApprovals.find((a) => a.requisitionId === req2.id)!;
    await decideApproval(second.id, s.manager.id, "approve");
    await expect(createPurchaseOrder(req2.id, s.manager.id)).rejects.toMatchObject({
      code: "BUDGET_EXCEEDED",
    });

    await cancelPurchaseOrder(po.purchaseOrderId, s.manager.id);
    await expect(createPurchaseOrder(req2.id, s.manager.id)).resolves.toMatchObject({
      totalMinor: 7500,
    });
  });
});

describe("cancelPurchaseOrder downstream guard", () => {
  async function openPo() {
    const s = await seedOrg();
    const req = await createRequisitionWithLine(s.requester.id, s.supplier.id, s.cc.id, 10, 1999);
    await submitRequisition(req.id, s.requester.id);
    const [approval] = await db.select().from(approvals);
    await decideApproval(approval.id, s.manager.id, "approve");
    const po = await createPurchaseOrder(req.id, s.manager.id);
    const [poLine] = (
      await db.execute(sql`SELECT id FROM po_lines WHERE purchase_order_id = ${po.purchaseOrderId}`)
    ).rows as { id: string }[];
    return { s, po, poLine };
  }

  it("blocks cancelling a PO that already has receipt lines", async () => {
    const { s, po, poLine } = await openPo();
    await addReceipt(po.purchaseOrderId, [{ poLineId: poLine.id, quantityReceived: 3 }], s.requester.id);
    await expect(cancelPurchaseOrder(po.purchaseOrderId, s.manager.id)).rejects.toMatchObject({
      code: "INVALID_STATE",
    });
  });

  it("blocks cancelling a PO that already has an invoice", async () => {
    const { s, po, poLine } = await openPo();
    await createInvoice(
      {
        supplierId: s.supplier.id,
        purchaseOrderId: po.purchaseOrderId,
        number: "INV-CANCEL-1",
        lines: [{ poLineId: poLine.id, quantity: 10, unitPriceMinor: 1999 }],
      },
      s.finance.id,
    );
    await expect(cancelPurchaseOrder(po.purchaseOrderId, s.manager.id)).rejects.toMatchObject({
      code: "INVALID_STATE",
    });
  });
});

describe("submitRequisition actor guard", () => {
  it("forbids a user other than the requester from submitting", async () => {
    const s = await seedOrg();
    const req = await createRequisitionWithLine(s.requester.id, s.supplier.id, s.cc.id, 1, 1999);
    await expect(submitRequisition(req.id, s.manager.id)).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("lets an ADMIN submit someone else's draft", async () => {
    const s = await seedOrg();
    const [admin] = await db
      .insert(users)
      .values({ name: "Admin Ada", email: `ada-${Date.now()}@hex.test`, role: "ADMIN" })
      .returning();
    const req = await createRequisitionWithLine(s.requester.id, s.supplier.id, s.cc.id, 1, 1999);
    await expect(submitRequisition(req.id, admin.id)).resolves.toMatchObject({ status: "SUBMITTED" });
  });
});

describe("createPurchaseOrder role guard", () => {
  async function approvedReq() {
    const s = await seedOrg();
    const req = await createRequisitionWithLine(s.requester.id, s.supplier.id, s.cc.id, 1, 1999);
    await submitRequisition(req.id, s.requester.id);
    const [approval] = await db.select().from(approvals);
    await decideApproval(approval.id, s.manager.id, "approve");
    return { s, req };
  }

  it("forbids a REQUESTER from creating a purchase order", async () => {
    const { s, req } = await approvedReq();
    await expect(createPurchaseOrder(req.id, s.requester.id)).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("lets FINANCE create a purchase order", async () => {
    const { s, req } = await approvedReq();
    await expect(createPurchaseOrder(req.id, s.finance.id)).resolves.toMatchObject({ totalMinor: 1999 });
  });
});

afterAll(async () => {
  await pool.end();
});

describe("notification event emission", () => {
  it("enqueues APPROVAL_REQUESTED per step with approver-role recipients", async () => {
    const s = await seedOrg();
    const req = await createRequisitionWithLine(s.requester.id, s.supplier.id, s.cc.id, 2, 1999);
    await submitRequisition(req.id, s.requester.id);

    const events = await db.select().from(integrationEventsTable);
    const requested = events.filter((e) => e.eventType === "APPROVAL_REQUESTED");
    expect(requested).toHaveLength(1);
    expect(requested[0].payload.to).toEqual([s.manager.email]);
  });

  it("enqueues REQUISITION_DECIDED to the requester on rejection", async () => {
    const s = await seedOrg();
    const req = await createRequisitionWithLine(s.requester.id, s.supplier.id, s.cc.id, 1, 1000);
    await submitRequisition(req.id, s.requester.id);
    const [approval] = await db.select().from(approvals);

    await decideApproval(approval.id, s.manager.id, "reject");

    const decided = (await db.select().from(integrationEventsTable))
      .filter((e) => e.eventType === "REQUISITION_DECIDED");
    expect(decided).toHaveLength(1);
    expect(decided[0].payload.to).toEqual([s.requester.email]);
    expect(decided[0].payload.decision).toBe("REJECTED");
  });

  it("notifies FINANCE users when matching produces exceptions", async () => {
    const s = await seedOrg();
    const req = await createRequisitionWithLine(s.requester.id, s.supplier.id, s.cc.id, 5, 2000);
    await submitRequisition(req.id, s.requester.id);
    const [approval] = await db.select().from(approvals);
    await decideApproval(approval.id, s.manager.id, "approve");
    const poResult = await createPurchaseOrder(req.id, s.manager.id);

    const [invoice] = await db
      .insert(invoices)
      .values({ supplierId: s.supplier.id, purchaseOrderId: poResult.purchaseOrderId, currency: "EUR", number: "INV-X" })
      .returning();
    const { invoiceLines } = await import("@/lib/db/schema");
    await db.insert(invoiceLines).values({
      invoiceId: invoice.id, poLineId: null, quantity: 9, unitPriceMinor: 1,
    });
    await matchInvoiceById(invoice.id, s.finance.id);

    const events = (await db.select().from(integrationEventsTable))
      .filter((e) => e.eventType === "INVOICE_EXCEPTION");
    expect(events).toHaveLength(1);
    expect(events[0].payload.to).toEqual([s.finance.email]);
    expect(events[0].payload.invoiceNumber).toBe("INV-X");
  });
});

describe("invoice tax does not change matching or the approved payload", () => {
  async function invoiceWith(rate: number | null, unitPriceMinor = 1999) {
    const s = await seedOrg();
    const req = await createRequisitionWithLine(s.requester.id, s.supplier.id, s.cc.id, 10, 1999);
    await submitRequisition(req.id, s.requester.id);
    for (const a of await db.select().from(approvals)) {
      await decideApproval(a.id, a.approverRole === "FINANCE" ? s.finance.id : s.manager.id, "approve");
    }
    const po = await createPurchaseOrder(req.id, s.manager.id);
    const [poLine] = (await db.execute(sql`SELECT id FROM po_lines WHERE purchase_order_id = ${po.purchaseOrderId}`)).rows as { id: string }[];
    await addReceipt(po.purchaseOrderId, [{ poLineId: poLine.id, quantityReceived: 10 }], s.requester.id);
    const inv = await createInvoice(
      {
        supplierId: s.supplier.id,
        purchaseOrderId: po.purchaseOrderId,
        number: "TAX-1",
        lines: [{ poLineId: poLine.id, quantity: 10, unitPriceMinor, taxRateBps: rate }],
      },
      s.finance.id,
    );
    return { s, inv };
  }

  async function matchResult(rate: number | null, unitPriceMinor: number) {
    await truncateAll();
    const { s, inv } = await invoiceWith(rate, unitPriceMinor);
    await matchInvoiceById(inv.id, s.finance.id);
    const [row] = await db.select().from(invoices).where(eq(invoices.id, inv.id));
    return { status: row.status, types: row.exceptions.map((e) => (e as { type: string }).type) };
  }

  it("matching result is the same with and without tax rates", async () => {
    for (const unitPriceMinor of [1999, 2500]) {
      const without = await matchResult(null, unitPriceMinor);
      expect(await matchResult(1900, unitPriceMinor)).toEqual(without);
      expect(await matchResult(0, unitPriceMinor)).toEqual(without);
    }
  });

  it("INVOICE_APPROVED totalMinor stays net and carries taxMinor and grossMinor", async () => {
    const { s, inv } = await invoiceWith(1900);
    await matchInvoiceById(inv.id, s.finance.id);
    await approveInvoice(inv.id, (await financeTwo()).id);
    const [event] = (await db.select().from(integrationEventsTable)).filter((e) => e.eventType === "INVOICE_APPROVED");
    expect(event.payload).toMatchObject({ totalMinor: 19990, taxMinor: 3798, grossMinor: 23788 });
  });
});


describe("a match and an approve of one invoice", () => {
  async function matchedInvoice() {
    const s = await seedOrg();
    const req = await createRequisitionWithLine(s.requester.id, s.supplier.id, s.cc.id, 10, 1999);
    await submitRequisition(req.id, s.requester.id);
    const [approval] = await db.select().from(approvals);
    await decideApproval(approval.id, s.manager.id, "approve");
    const po = await createPurchaseOrder(req.id, s.manager.id);
    const [poLine] = (await db.execute(sql`SELECT id FROM po_lines WHERE purchase_order_id = ${po.purchaseOrderId}`)).rows as { id: string }[];
    await addReceipt(po.purchaseOrderId, [{ poLineId: poLine.id, quantityReceived: 10 }], s.requester.id);
    const invoice = await createInvoice(
      {
        supplierId: s.supplier.id,
        purchaseOrderId: po.purchaseOrderId,
        number: "RACE-1",
        lines: [{ poLineId: poLine.id, quantity: 10, unitPriceMinor: 1999 }],
      },
      s.finance.id,
    );
    await matchInvoiceById(invoice.id, s.finance.id);
    return { s, po, invoice };
  }

  const blockedLocks = async () =>
    (
      await db.execute(sql`
        SELECT count(*)::int AS n FROM pg_locks l JOIN pg_stat_activity a ON a.pid = l.pid
        WHERE NOT l.granted AND a.datname = current_database()`)
    ).rows[0].n as number;

  it("a match that overlaps an approve cannot move an APPROVED invoice", async () => {
    const { s, po, invoice } = await matchedInvoice();
    const holder = new pg.Client({ connectionString: process.env.DATABASE_URL });
    await holder.connect();
    try {
      await holder.query("BEGIN");
      await holder.query("SELECT id FROM purchase_orders WHERE id = $1 FOR UPDATE", [po.purchaseOrderId]);
      let settled = false;
      const match = matchInvoiceById(invoice.id, s.finance.id).finally(() => {
        settled = true;
      });
      const refused = expect(match).rejects.toMatchObject({
        code: "INVALID_STATE",
        message: "Approved invoice cannot be re-matched",
      });
      while (!settled && (await blockedLocks()) !== 1);
      await approveInvoice(invoice.id, (await financeTwo()).id);
      await holder.query("COMMIT");
      await refused;
    } finally {
      await holder.end();
    }
    const [row] = await db.select().from(invoices).where(eq(invoices.id, invoice.id));
    expect(row.status).toBe("APPROVED");
    const approved = (await db.select().from(integrationEventsTable)).filter((e) => e.eventType === "INVOICE_APPROVED");
    expect(approved).toHaveLength(1);
  });
});
