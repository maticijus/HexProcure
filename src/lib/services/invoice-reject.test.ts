import { describe, it, expect, beforeEach, afterAll, vi } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import { db, pool } from "@/lib/db";
import { approvals, auditEvents, budgetReservations, integrationEvents, invoiceApprovals, invoices, users } from "@/lib/db/schema";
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
import { runWithToken } from "@/lib/services/actor-context";
import { proposeEInvoiceLinks } from "@/lib/services/einvoice-import";
import type { EInvoiceDraft } from "@/domain/einvoice";
import { writeMatchResult } from "@/lib/services/p2p/invoice-core";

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

/** 10 000 needs one MANAGER step, 50 000 a MANAGER step then a FINANCE step. */
const ONE_STEP = 10_000;
const TWO_STEPS = 50_000;
/** 80 000 needs one FINANCE step. */
const FINANCE_STEP = 80_000;

const user = async (role: "MANAGER" | "FINANCE" | "ADMIN" | "REQUESTER") => {
  const [row] = await db.insert(users).values({ name: role, email: `${role}-${crypto.randomUUID()}@hex.test`, role }).returning();
  return row;
};
const stored = async (id: string) => (await db.select().from(invoices).where(eq(invoices.id, id)))[0];
const reservations = (invoiceId: string) => db.select().from(budgetReservations).where(eq(budgetReservations.invoiceId, invoiceId));
const audits = (id: string, action: string) =>
  db.select().from(auditEvents).where(and(eq(auditEvents.entityId, id), eq(auditEvents.action, action)));

async function orderInvoice() {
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


/** The person who enters a document cannot approve it, so the approver is a second FINANCE user. */
async function financeTwo() {
  const [row] = await db
    .insert(users)
    .values({ name: "Finn Finance", email: `finn-${crypto.randomUUID()}@hex.test`, role: "FINANCE" })
    .returning();
  return row;
}

describe("rejecting an invoice without a purchase order", () => {
  it("an approver rejects at step one with a reason and the invoice is REJECTED", async () => {
    const s = await seedOrg();
    const inv = await createInvoice(noOrder(s, ONE_STEP), s.finance.id);
    expect(await rejectInvoice(inv.id, { reason: "  wrong supplier  " }, s.manager.id)).toEqual({ status: "REJECTED" });
    expect(await stored(inv.id)).toMatchObject({
      status: "REJECTED",
      closedByUserId: s.manager.id,
      closeReason: "wrong supplier",
    });
    expect((await stored(inv.id)).closedAt).toBeInstanceOf(Date);
  });

  it("an approver rejects at step two and the first decision stays", async () => {
    const s = await seedOrg();
    const inv = await createInvoice(noOrder(s, TWO_STEPS), s.finance.id);
    await approveInvoice(inv.id, s.manager.id);
    await rejectInvoice(inv.id, { reason: "duplicate" }, (await user("FINANCE")).id);
    const steps = await db.select().from(invoiceApprovals).where(eq(invoiceApprovals.invoiceId, inv.id));
    expect(steps.filter((r) => r.decidedByUserId === s.manager.id)).toHaveLength(1);
    expect(steps.filter((r) => r.decidedAt === null)).toHaveLength(1);
    expect((await stored(inv.id)).status).toBe("REJECTED");
    expect((await audits(inv.id, "REJECTED"))[0].payload).toMatchObject({ from: "MATCHED", to: "REJECTED", step: 1 });
  });

  it("the person who entered the invoice may reject it when they hold the role", async () => {
    const s = await seedOrg();
    const inv = await createInvoice(noOrder(s, FINANCE_STEP), s.finance.id);
    await rejectInvoice(inv.id, { reason: "typed twice" }, s.finance.id);
    expect((await stored(inv.id)).status).toBe("REJECTED");
  });

  it("a reject needs a reason of 1 to 500 characters", async () => {
    const s = await seedOrg();
    const inv = await createInvoice(noOrder(s, ONE_STEP), s.finance.id);
    for (const reason of ["", "   ", undefined, null, 7, "x".repeat(501)]) {
      await expect(rejectInvoice(inv.id, { reason }, s.manager.id)).rejects.toMatchObject({ code: "VALIDATION" });
    }
    expect((await stored(inv.id)).status).toBe("MATCHED");
    await rejectInvoice(inv.id, { reason: "x".repeat(500) }, s.manager.id);
    expect((await stored(inv.id)).closeReason).toHaveLength(500);
  });

  it("a rejected invoice consumes no budget", async () => {
    const s = await seedOrg();
    const inv = await createInvoice(noOrder(s, TWO_STEPS), s.finance.id);
    await approveInvoice(inv.id, s.manager.id);
    await rejectInvoice(inv.id, { reason: "no" }, (await user("FINANCE")).id);
    expect(await reservations(inv.id)).toHaveLength(0);
    expect(await db.select().from(integrationEvents)).toHaveLength(0);
  });

  it("a rejected invoice cannot be approved, matched or rejected again", async () => {
    const s = await seedOrg();
    const inv = await createInvoice(noOrder(s, ONE_STEP), s.finance.id);
    await rejectInvoice(inv.id, { reason: "no" }, s.manager.id);
    const ada = await user("ADMIN");
    await expect(approveInvoice(inv.id, ada.id)).rejects.toMatchObject({ code: "INVALID_STATE" });
    await expect(matchInvoiceById(inv.id, s.finance.id)).rejects.toMatchObject({ code: "INVALID_STATE" });
    await expect(rejectInvoice(inv.id, { reason: "again" }, ada.id)).rejects.toMatchObject({ code: "INVALID_STATE" });
    expect(await stored(inv.id)).toMatchObject({ status: "REJECTED", closeReason: "no" });
  });

  it("a wrong role cannot reject", async () => {
    const s = await seedOrg();
    const inv = await createInvoice(noOrder(s, ONE_STEP), s.finance.id);
    for (const actor of [s.requester, s.finance]) {
      await expect(rejectInvoice(inv.id, { reason: "no" }, actor.id)).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
    expect((await stored(inv.id)).status).toBe("MATCHED");
  });

  it("an unknown invoice is NOT_FOUND", async () => {
    const s = await seedOrg();
    await expect(rejectInvoice(crypto.randomUUID(), { reason: "no" }, s.finance.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("an invoice with a purchase order is rejected by FINANCE or ADMIN", async () => {
    const { s, invoice } = await orderInvoice();
    await matchInvoiceById(invoice.id, s.finance.id);
    await expect(rejectInvoice(invoice.id, { reason: "no" }, s.manager.id)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await rejectInvoice(invoice.id, { reason: "no" }, (await user("ADMIN")).id);
    expect((await stored(invoice.id)).status).toBe("REJECTED");
  });

  it("an API token cannot reject, also in the service", async () => {
    const s = await seedOrg();
    const inv = await createInvoice(noOrder(s, ONE_STEP), s.finance.id);
    await expect(
      runWithToken({ id: "t", kind: "user", label: null }, () => rejectInvoice(inv.id, { reason: "no" }, s.manager.id)),
    ).rejects.toMatchObject({ code: "FORBIDDEN", message: expect.stringContaining("session") });
    expect((await stored(inv.id)).status).toBe("MATCHED");
  });

  it("a reject is audited with actor, old state, new state and reason", async () => {
    const s = await seedOrg();
    const inv = await createInvoice(noOrder(s, ONE_STEP), s.finance.id);
    await rejectInvoice(inv.id, { reason: "wrong supplier" }, s.manager.id);
    const rows = await audits(inv.id, "REJECTED");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ entityType: "invoice", actorUserId: s.manager.id });
    expect(rows[0].payload).toEqual({ from: "MATCHED", to: "REJECTED", reason: "wrong supplier", step: 0 });
  });

  it("a new invoice can reuse the number of a rejected one", async () => {
    const s = await seedOrg();
    const first = await createInvoice(noOrder(s, ONE_STEP, "NP-7"), s.finance.id);
    await expect(createInvoice(noOrder(s, ONE_STEP, "NP-7"), s.finance.id)).rejects.toBeDefined();
    await rejectInvoice(first.id, { reason: "typo in amount" }, s.manager.id);
    const second = await createInvoice(noOrder(s, 12_000, "NP-7"), s.finance.id);
    expect(second.id).not.toBe(first.id);
    expect((await stored(first.id)).status).toBe("REJECTED");
  });
});

describe("rejecting a credit note", () => {
  async function approvedNoOrderInvoice() {
    const s = await seedOrg();
    const inv = await createInvoice(noOrder(s, ONE_STEP), s.finance.id);
    await approveInvoice(inv.id, s.manager.id);
    return { s, inv };
  }
  const note = (s: Org, creditedInvoiceId: string, amount: number) =>
    createInvoice(
      {
        kind: "CREDIT_NOTE",
        creditedInvoiceId,
        supplierId: s.supplier.id,
        number: `CN-${crypto.randomUUID()}`,
        lines: [{ description: "Refund", quantity: 1, unitPriceMinor: amount, costCenterId: s.cc.id }],
      },
      s.finance.id,
    );

  it("a matched credit note is rejected and stops counting toward the credit cap", async () => {
    const { s, inv } = await approvedNoOrderInvoice();
    const first = await note(s, inv.id, ONE_STEP);
    expect((await matchInvoiceById(first.id, s.finance.id)).status).toBe("MATCHED");
    const second = await note(s, inv.id, ONE_STEP);
    expect((await matchInvoiceById(second.id, s.finance.id)).status).toBe("EXCEPTION");
    expect(await rejectInvoice(first.id, { reason: "wrong amount" }, s.finance.id)).toEqual({ status: "REJECTED" });
    expect((await audits(first.id, "REJECTED"))[0].payload).toMatchObject({ from: "MATCHED", step: null });
    expect((await matchInvoiceById(second.id, s.finance.id)).status).toBe("MATCHED");
    expect(await reservations(first.id)).toHaveLength(0);
  });

  it("a credit note in PENDING or EXCEPTION is rejected by FINANCE or ADMIN only", async () => {
    const { s, inv } = await approvedNoOrderInvoice();
    const pending = await note(s, inv.id, 1_000);
    await expect(rejectInvoice(pending.id, { reason: "no" }, s.manager.id)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await rejectInvoice(pending.id, { reason: "no" }, (await user("ADMIN")).id);
    const over = await note(s, inv.id, ONE_STEP + 1);
    expect((await matchInvoiceById(over.id, s.finance.id)).status).toBe("EXCEPTION");
    await rejectInvoice(over.id, { reason: "over the invoice" }, s.finance.id);
    expect((await stored(over.id)).status).toBe("REJECTED");
  });

  it("an approved credit note cannot be rejected", async () => {
    const { s, inv } = await approvedNoOrderInvoice();
    const n = await note(s, inv.id, 1_000);
    await matchInvoiceById(n.id, s.finance.id);
    await approveInvoice(n.id, (await financeTwo()).id);
    await expect(rejectInvoice(n.id, { reason: "no" }, s.finance.id)).rejects.toMatchObject({ code: "INVALID_STATE" });
    expect((await stored(n.id)).status).toBe("APPROVED");
  });

  it("an e-invoice credit note does not attach to a rejected invoice with the same number", async () => {
    const { s } = await approvedNoOrderInvoice();
    const dup = await createInvoice(noOrder(s, 20_000, "NP-9"), s.finance.id);
    const [supplier] = await db.execute(sql`SELECT name FROM suppliers WHERE id = ${s.supplier.id}`).then((r) => r.rows as { name: string }[]);
    const draft = {
      format: "UBL", kind: "CREDIT_NOTE", number: "CN-E1", issueDate: "2026-11-02", dueDate: null, currency: "EUR",
      supplierName: supplier.name, supplierTaxId: null, buyerName: null, orderReference: null, creditedInvoiceNumber: "NP-9",
      statedNetMinor: null, statedTaxMinor: null, statedGrossMinor: null, allowanceTotalMinor: 0, chargeTotalMinor: 0, lines: [], warnings: [],
    } as EInvoiceDraft;
    await rejectInvoice(dup.id, { reason: "no" }, s.manager.id);
    const none = await proposeEInvoiceLinks(draft);
    expect(none.creditedInvoiceId).toBeNull();
    expect(none.warnings).toEqual([{ code: "CREDITED_INVOICE_NOT_FOUND" }]);
    const again = await createInvoice(noOrder(s, 20_000, "NP-9"), s.finance.id);
    await approveInvoice(again.id, s.manager.id);
    expect((await proposeEInvoiceLinks(draft)).creditedInvoiceId).toBe(again.id);
  });
});

describe("writeMatchResult", () => {
  it("refuses a rejected invoice with the final-state sentence", async () => {
    const s = await seedOrg();
    const inv = await createInvoice(noOrder(s, ONE_STEP), s.finance.id);
    await rejectInvoice(inv.id, { reason: "no" }, s.manager.id);
    await expect(db.transaction((tx) => writeMatchResult(tx, inv.id, "MATCHED", []))).rejects.toMatchObject({
      code: "INVALID_STATE",
      message: "A rejected or voided invoice cannot be re-matched",
    });
    expect((await stored(inv.id)).status).toBe("REJECTED");
  });

  it("refuses an approved invoice", async () => {
    const s = await seedOrg();
    const inv = await createInvoice(noOrder(s, ONE_STEP), s.finance.id);
    await approveInvoice(inv.id, s.manager.id);
    await expect(db.transaction((tx) => writeMatchResult(tx, inv.id, "EXCEPTION", []))).rejects.toMatchObject({
      code: "INVALID_STATE",
      message: "Approved invoice cannot be re-matched",
    });
    expect((await stored(inv.id)).status).toBe("APPROVED");
  });
});

describe("approve against reject", () => {
  it("approve and reject of one step started together: exactly one wins", async () => {
    const s = await seedOrg();
    const ada = await user("ADMIN");
    for (let i = 0; i < 20; i++) {
      const inv = await createInvoice(noOrder(s, ONE_STEP, `RACE-${i}`), s.finance.id);
      const results = await Promise.allSettled([
        approveInvoice(inv.id, s.manager.id),
        rejectInvoice(inv.id, { reason: "race" }, ada.id),
      ]);
      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      const lost = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
      expect(lost.reason).toMatchObject({ code: "INVALID_STATE" });
      const row = await stored(inv.id);
      if (row.status === "APPROVED") {
        expect((await reservations(inv.id)).length).toBeGreaterThan(0);
        expect(row).toMatchObject({ closedAt: null, closedByUserId: null, closeReason: null });
      } else {
        expect(row.status).toBe("REJECTED");
        expect(await reservations(inv.id)).toHaveLength(0);
      }
    }
  });
});

describe("a reject that Postgres aborts with 40P01", () => {
  it("runs the transaction once more: one result, one audit row", async () => {
    const s = await seedOrg();
    const admin = await user("ADMIN");
    const inv = await createInvoice(noOrder(s, ONE_STEP), s.finance.id);
    const real = db.transaction.bind(db);
    // The first attempt does all its writes, then Postgres raises a deadlock inside the same transaction.
    const spy = vi.spyOn(db, "transaction").mockImplementationOnce((run, config) =>
      real(async (tx) => {
        const result = await run(tx);
        await tx.execute(sql`DO $$ BEGIN RAISE EXCEPTION 'deadlock' USING ERRCODE = '40P01'; END $$`);
        return result;
      }, config),
    );
    try {
      await expect(rejectInvoice(inv.id, { reason: "duplicate" }, admin.id)).resolves.toEqual({ status: "REJECTED" });
      expect(spy).toHaveBeenCalledTimes(2);
    } finally {
      spy.mockRestore();
    }
    expect((await stored(inv.id)).status).toBe("REJECTED");
    expect(await audits(inv.id, "REJECTED")).toHaveLength(1);
  });
});
