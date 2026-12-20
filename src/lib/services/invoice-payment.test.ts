import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { eq } from "drizzle-orm";
import { db, pool } from "@/lib/db";
import { approvals, auditEvents, integrationEvents, invoicePaymentStatus, invoiceStatus, invoices, paymentFileItems, paymentFiles, poLines, users } from "@/lib/db/schema";
import { createRequisitionWithLine, seedOrg, truncateAll } from "@/lib/testing/seed";
import {
  addReceipt,
  approveInvoice,
  createInvoice,
  createPurchaseOrder,
  decideApproval,
  DomainError,
  matchInvoiceById,
  recordInvoicePayment,
  revertInvoicePayment,
  setInvoiceTerms,
  submitRequisition,
} from "@/lib/services/p2p";
import { getInvoice, listInvoices, parseListQuery } from "@/lib/services/reads";
import { rejectInvoice } from "@/lib/services/p2p/invoice-reject";
import { runWithToken } from "@/lib/services/actor-context";
import { analyticsSummary, spendByGroup } from "@/lib/services/analytics";

beforeEach(truncateAll);
afterAll(() => pool.end());

/** One PO with a 10 x 1999 goods line, received in full. */
async function receivedPo() {
  const s = await seedOrg();
  const req = await createRequisitionWithLine(s.requester.id, s.supplier.id, s.cc.id, 10, 1999);
  await submitRequisition(req.id, s.requester.id);
  for (const a of await db.select().from(approvals).where(eq(approvals.requisitionId, req.id))) {
    await decideApproval(a.id, a.approverRole === "FINANCE" ? s.finance.id : s.manager.id, "approve");
  }
  const po = await createPurchaseOrder(req.id, s.manager.id);
  const [poLine] = await db.select().from(poLines).where(eq(poLines.purchaseOrderId, po.purchaseOrderId));
  await addReceipt(po.purchaseOrderId, [{ poLineId: poLine.id, quantityReceived: 10 }], s.requester.id);
  return { s, poId: po.purchaseOrderId, poLine };
}


/** The person who enters a document cannot approve it, so the approver is a second FINANCE user. */
async function financeTwo() {
  const [row] = await db
    .insert(users)
    .values({ name: "Finn Finance", email: `finn-${crypto.randomUUID()}@hex.test`, role: "FINANCE" })
    .returning();
  return row;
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
    await approveInvoice(inv.id, (await financeTwo()).id);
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

  it("analytics spend counts a goods line that carries an amount at quantity times unit price", async () => {
    const { s, poId, poLine } = await receivedPo();
    const inv = await createInvoice(
      {
        supplierId: s.supplier.id,
        purchaseOrderId: poId,
        number: "NB-2",
        lines: [{ poLineId: poLine.id, quantity: 10, unitPriceMinor: 1999, amountMinor: 5 }],
      },
      s.finance.id,
    );
    await matchInvoiceById(inv.id, s.finance.id);
    await approveInvoice(inv.id, (await financeTwo()).id);
    for (const groupBy of ["supplier", "costCenter", "month"] as const) {
      expect((await spendByGroup({ groupBy })).map((r) => r.totalMinor), groupBy).toEqual([19990]);
    }
    expect((await analyticsSummary()).totals[0].totalMinor).toBe(19990);
  });
});

async function invoiceFor(number: string, upTo: "PENDING" | "MATCHED" | "APPROVED", terms: { issueDate?: string; paymentTermsDays?: number } = {}) {
  await truncateAll(); // one organisation at a time: seedOrg twice would overlap its approval rules
  const { s, poId, poLine } = await receivedPo();
  const inv = await createInvoice(
    { supplierId: s.supplier.id, purchaseOrderId: poId, number, ...terms, lines: [{ poLineId: poLine.id, quantity: 10, unitPriceMinor: 1999 }] },
    s.finance.id,
  );
  if (upTo !== "PENDING") await matchInvoiceById(inv.id, s.finance.id);
  if (upTo === "APPROVED") await approveInvoice(inv.id, (await financeTwo()).id);
  return { s, inv };
}

const row = async (id: string) => (await db.select().from(invoices).where(eq(invoices.id, id)))[0];
const actions = async (id: string) =>
  (await db.select().from(auditEvents).where(eq(auditEvents.entityId, id))).map((e) => e.action);
const failsWith = (promise: Promise<unknown>, code: string) =>
  expect(promise).rejects.toMatchObject({ constructor: DomainError, code });
const adminUser = async () => (await db.insert(users).values({ name: "Admin Ada", email: `ada-${crypto.randomUUID()}@hex.test`, role: "ADMIN" }).returning())[0];

describe("setInvoiceTerms", () => {
  it("due date defaults to issue date plus terms", async () => {
    const { s, inv } = await invoiceFor("TR-1", "APPROVED");
    await setInvoiceTerms(inv.id, { issueDate: "2026-12-01", paymentTermsDays: 30 }, s.finance.id);
    expect(await row(inv.id)).toMatchObject({ issueDate: "2026-12-01", dueDate: "2026-12-31", paymentTermsDays: 30 });
    expect(await actions(inv.id)).toContain("PAYMENT_TERMS_SET");
  });

  it("createInvoice takes the terms and applies the same default", async () => {
    const { inv } = await invoiceFor("TR-2", "PENDING", { issueDate: "2026-12-01", paymentTermsDays: 14 });
    expect(await row(inv.id)).toMatchObject({ issueDate: "2026-12-01", dueDate: "2026-12-15", paymentTermsDays: 14 });
  });

  it("refuses bad terms with VALIDATION and changes nothing", async () => {
    const { s, inv } = await invoiceFor("TR-3", "APPROVED");
    await failsWith(setInvoiceTerms(inv.id, { paymentTermsDays: 366 }, s.finance.id), "VALIDATION");
    await failsWith(setInvoiceTerms(inv.id, { issueDate: "2026-02-30" }, s.finance.id), "VALIDATION");
    expect(await row(inv.id)).toMatchObject({ issueDate: null, dueDate: null, paymentTermsDays: null });
  });

  it("terms cannot change on a PAID invoice", async () => {
    const { s, inv } = await invoiceFor("TR-4", "APPROVED", { issueDate: "2026-12-01", paymentTermsDays: 30 });
    await recordInvoicePayment(inv.id, "2026-12-05", s.finance.id);
    await failsWith(setInvoiceTerms(inv.id, { paymentTermsDays: 60 }, s.finance.id), "INVALID_STATE");
    expect(await row(inv.id)).toMatchObject({ paymentTermsDays: 30, dueDate: "2026-12-31" });
  });

  it("terms cannot change on a rejected invoice", async () => {
    const { s, inv } = await invoiceFor("TR-6", "MATCHED");
    await rejectInvoice(inv.id, { reason: "wrong price" }, (await adminUser()).id);
    await failsWith(setInvoiceTerms(inv.id, { paymentTermsDays: 30 }, s.finance.id), "INVALID_STATE");
    await expect(setInvoiceTerms(inv.id, { paymentTermsDays: 30 }, s.finance.id)).rejects.toMatchObject({ message: "Terms cannot change on a rejected or voided invoice" });
    expect(await row(inv.id)).toMatchObject({ status: "REJECTED", paymentTermsDays: null, dueDate: null });
  });

  it("only FINANCE or ADMIN sets terms, and an unknown invoice is NOT_FOUND", async () => {
    const { s, inv } = await invoiceFor("TR-5", "APPROVED");
    await failsWith(setInvoiceTerms(inv.id, { paymentTermsDays: 30 }, s.manager.id), "FORBIDDEN");
    await failsWith(setInvoiceTerms(crypto.randomUUID(), { paymentTermsDays: 30 }, s.finance.id), "NOT_FOUND");
    await setInvoiceTerms(inv.id, { paymentTermsDays: 30 }, (await adminUser()).id);
    expect((await row(inv.id)).paymentTermsDays).toBe(30);
  });
});

describe("recordInvoicePayment", () => {
  it("only FINANCE or ADMIN records a payment", async () => {
    const { s, inv } = await invoiceFor("PY-1", "APPROVED");
    await failsWith(recordInvoicePayment(inv.id, "2026-12-05", s.requester.id), "FORBIDDEN");
    await failsWith(recordInvoicePayment(inv.id, "2026-12-05", s.manager.id), "FORBIDDEN");
    expect((await row(inv.id)).paymentStatus).toBe("UNPAID");
    await recordInvoicePayment(inv.id, "2026-12-05", s.finance.id);
    expect(await row(inv.id)).toMatchObject({ paymentStatus: "PAID", paidOn: "2026-12-05" });
    expect(await actions(inv.id)).toContain("PAYMENT_RECORDED");
    const second = await invoiceFor("PY-1b", "APPROVED");
    await recordInvoicePayment(second.inv.id, "2026-12-06", (await adminUser()).id);
    expect((await row(second.inv.id)).paymentStatus).toBe("PAID");
  });

  it("a payment is refused unless the invoice is APPROVED", async () => {
    for (const upTo of ["PENDING", "MATCHED"] as const) {
      const { s, inv } = await invoiceFor(`PY-2-${upTo}`, upTo);
      await failsWith(recordInvoicePayment(inv.id, "2026-12-05", s.finance.id), "INVALID_STATE");
      expect(await row(inv.id)).toMatchObject({ paymentStatus: "UNPAID", paidOn: null });
    }
    const { s, inv } = await invoiceFor("PY-2-EXC", "MATCHED");
    await db.update(invoices).set({ status: "EXCEPTION" }).where(eq(invoices.id, inv.id));
    await failsWith(recordInvoicePayment(inv.id, "2026-12-05", s.finance.id), "INVALID_STATE");
    await failsWith(recordInvoicePayment(crypto.randomUUID(), "2026-12-05", s.finance.id), "NOT_FOUND");
  });

  it("two concurrent payments record one", async () => {
    const { s, inv } = await invoiceFor("PY-3", "APPROVED");
    const results = await Promise.allSettled([
      recordInvoicePayment(inv.id, "2026-12-05", s.finance.id),
      recordInvoicePayment(inv.id, "2026-12-06", s.finance.id),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const lost = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
    expect(lost.reason).toMatchObject({ code: "INVALID_STATE" });
    expect((await actions(inv.id)).filter((a) => a === "PAYMENT_RECORDED")).toHaveLength(1);
  });

  it("refuses a malformed or future paid date", async () => {
    const { s, inv } = await invoiceFor("PY-4", "APPROVED");
    await failsWith(recordInvoicePayment(inv.id, "05.12.2026", s.finance.id), "VALIDATION");
    await failsWith(recordInvoicePayment(inv.id, "2999-01-01", s.finance.id), "VALIDATION");
    expect((await row(inv.id)).paymentStatus).toBe("UNPAID");
  });
});

describe("revertInvoicePayment", () => {
  it("undo returns the invoice to UNPAID and clears the date", async () => {
    const { s, inv } = await invoiceFor("RV-1", "APPROVED");
    await recordInvoicePayment(inv.id, "2026-12-05", s.finance.id);
    await failsWith(revertInvoicePayment(inv.id, s.manager.id), "FORBIDDEN");
    await revertInvoicePayment(inv.id, s.finance.id);
    expect(await row(inv.id)).toMatchObject({ paymentStatus: "UNPAID", paidOn: null, status: "APPROVED" });
    expect(await actions(inv.id)).toContain("PAYMENT_REVERTED");
    await failsWith(revertInvoicePayment(inv.id, s.finance.id), "INVALID_STATE");
  });
});

describe("payment status beside the matching status", () => {
  it("matching and approval ignore payment status", async () => {
    expect(invoiceStatus.enumValues).toEqual(["PENDING", "MATCHED", "EXCEPTION", "APPROVED", "REJECTED", "VOIDED"]);
    expect(invoicePaymentStatus.enumValues).toEqual(["UNPAID", "PAID", "SCHEDULED"]);
    const { s, inv } = await invoiceFor("MA-1", "PENDING", { issueDate: "2026-12-01", paymentTermsDays: 30 });
    await db.update(invoices).set({ paymentStatus: "PAID", paidOn: "2026-12-02" }).where(eq(invoices.id, inv.id));
    expect((await matchInvoiceById(inv.id, s.finance.id)).status).toBe("MATCHED");
    await approveInvoice(inv.id, (await financeTwo()).id);
    expect((await row(inv.id)).status).toBe("APPROVED");
    const other = await invoiceFor("MA-2", "PENDING");
    expect((await matchInvoiceById(other.inv.id, other.s.finance.id)).status).toBe("MATCHED");
  });
});

describe("reads", () => {
  const list = () => listInvoices(parseListQuery("http://x/i", "invoice"));

  it("overdue is derived, not stored: list and detail return the five fields", async () => {
    const { s, inv } = await invoiceFor("RD-1", "APPROVED");
    const [fresh] = await list();
    expect(fresh).toMatchObject({ issueDate: null, dueDate: null, paymentTermsDays: null, paymentStatus: "UNPAID", paidOn: null, overdue: false });

    await setInvoiceTerms(inv.id, { issueDate: "2020-01-01", paymentTermsDays: 30 }, s.finance.id);
    const [late] = await list();
    expect(late).toMatchObject({ dueDate: "2020-01-31", overdue: true });
    expect(await getInvoice(inv.id)).toMatchObject({ issueDate: "2020-01-01", dueDate: "2020-01-31", paymentTermsDays: 30, overdue: true });

    await setInvoiceTerms(inv.id, { issueDate: "2999-01-01" }, s.finance.id);
    expect((await getInvoice(inv.id)).overdue).toBe(false);

    await setInvoiceTerms(inv.id, { issueDate: "2020-01-01" }, s.finance.id);
    await recordInvoicePayment(inv.id, "2026-12-05", s.finance.id);
    expect(await getInvoice(inv.id)).toMatchObject({ paymentStatus: "PAID", paidOn: "2026-12-05", overdue: false });

    const cols = await pool.query(`SELECT column_name FROM information_schema.columns WHERE table_name = 'invoices' AND column_name ILIKE '%overdue%'`);
    expect(cols.rows).toEqual([]);
  });

  it("a pending invoice past its due date is not overdue", async () => {
    const { inv } = await invoiceFor("RD-2", "PENDING", { issueDate: "2020-01-01", paymentTermsDays: 30 });
    expect((await getInvoice(inv.id)).overdue).toBe(false);
  });
});

describe("payment date and terms at create", () => {
  it("refuses a paidOn earlier than the issue date and accepts the issue date itself", async () => {
    const { s, inv } = await invoiceFor("PD-1", "APPROVED", { issueDate: "2026-12-10", paymentTermsDays: 30 });
    await failsWith(recordInvoicePayment(inv.id, "2026-12-09", s.finance.id), "VALIDATION");
    expect(await row(inv.id)).toMatchObject({ paymentStatus: "UNPAID", paidOn: null });
    await recordInvoicePayment(inv.id, "2026-12-10", s.finance.id);
    expect((await row(inv.id)).paymentStatus).toBe("PAID");
  });

  it("an invoice without an issue date takes any paid date up to today", async () => {
    const { s, inv } = await invoiceFor("PD-2", "APPROVED");
    await recordInvoicePayment(inv.id, "2001-01-01", s.finance.id);
    expect((await row(inv.id)).paidOn).toBe("2001-01-01");
  });

  it("terms at create are refused for any actor but FINANCE or ADMIN", async () => {
    await truncateAll();
    const { s, poId, poLine } = await receivedPo();
    const lines = [{ poLineId: poLine.id, quantity: 10, unitPriceMinor: 1999 }];
    const base = { supplierId: s.supplier.id, purchaseOrderId: poId };
    await failsWith(createInvoice({ ...base, number: "CT-1", paymentTermsDays: 30, lines }, s.requester.id), "FORBIDDEN");
    await failsWith(createInvoice({ ...base, number: "CT-1", issueDate: "2026-12-01", lines }, s.manager.id), "FORBIDDEN");
    expect(await db.select().from(invoices)).toHaveLength(0);
    const plain = await createInvoice({ ...base, number: "CT-2", lines }, s.finance.id);
    expect((await row(plain.id)).paymentTermsDays).toBeNull();
    const withTerms = await createInvoice({ ...base, number: "CT-3", issueDate: "2026-12-01", paymentTermsDays: 30, lines }, s.finance.id);
    expect(await row(withTerms.id)).toMatchObject({ dueDate: "2026-12-31" });
  });
});

describe("payment actions need a session", () => {
  const token = { id: crypto.randomUUID(), kind: "user", label: null };

  it("any token is refused in all three services, whoever owns it", async () => {
    const { s, inv } = await invoiceFor("TK-1", "APPROVED");
    await failsWith(runWithToken(token, () => setInvoiceTerms(inv.id, { paymentTermsDays: 30 }, s.finance.id)), "FORBIDDEN");
    await failsWith(runWithToken(token, () => recordInvoicePayment(inv.id, "2026-12-05", s.finance.id)), "FORBIDDEN");
    expect(await row(inv.id)).toMatchObject({ paymentStatus: "UNPAID", paidOn: null, paymentTermsDays: null });
    await recordInvoicePayment(inv.id, "2026-12-05", s.finance.id);
    await failsWith(runWithToken(token, () => revertInvoicePayment(inv.id, s.finance.id)), "FORBIDDEN");
    expect((await row(inv.id)).paymentStatus).toBe("PAID");
  });
});

describe("revertInvoicePayment needs an APPROVED invoice", () => {
  it("undo is refused when the invoice is not APPROVED, and the payment stays", async () => {
    const { s, inv } = await invoiceFor("RV-2", "APPROVED");
    await recordInvoicePayment(inv.id, "2026-12-05", s.finance.id);
    await db.update(invoices).set({ status: "MATCHED" }).where(eq(invoices.id, inv.id));
    await failsWith(revertInvoicePayment(inv.id, s.finance.id), "INVALID_STATE");
    expect(await row(inv.id)).toMatchObject({ paymentStatus: "PAID", paidOn: "2026-12-05" });
  });
});

describe("payment files and the payment status", () => {
  const schedule = (id: string) => db.update(invoices).set({ paymentStatus: "SCHEDULED" }).where(eq(invoices.id, id));
  const liveItem = async (invoiceId: string, userId: string) => {
    const [f] = await db.insert(paymentFiles).values({ id: crypto.randomUUID(), createdByUserId: userId, executionDate: "2030-01-01", currency: "EUR", totalMinor: 1, itemCount: 1, storageKey: "k", sha256: "h", sizeBytes: 1 }).returning();
    await db.insert(paymentFileItems).values({ id: crypto.randomUUID(), paymentFileId: f.id, invoiceId, amountMinor: 1, ibanLast4: "0001" });
  };

  it("payment can be recorded on a SCHEDULED invoice", async () => {
    const { s, inv } = await invoiceFor("SC-1", "APPROVED");
    await schedule(inv.id);
    await recordInvoicePayment(inv.id, "2026-12-05", s.finance.id);
    expect(await row(inv.id)).toMatchObject({ paymentStatus: "PAID", paidOn: "2026-12-05" });
  });

  it("undoing a payment returns the invoice to SCHEDULED while its file is live", async () => {
    const { s, inv } = await invoiceFor("SC-2", "APPROVED");
    await schedule(inv.id);
    await liveItem(inv.id, s.finance.id);
    await recordInvoicePayment(inv.id, "2026-12-05", s.finance.id);
    await revertInvoicePayment(inv.id, s.finance.id);
    expect(await row(inv.id)).toMatchObject({ paymentStatus: "SCHEDULED", paidOn: null });
    await recordInvoicePayment(inv.id, "2026-12-05", s.finance.id);
    await db.update(paymentFileItems).set({ releasedAt: new Date() });
    await revertInvoicePayment(inv.id, s.finance.id);
    expect((await row(inv.id)).paymentStatus).toBe("UNPAID");
  });

  it("terms can change on a SCHEDULED invoice and the status stays", async () => {
    const { s, inv } = await invoiceFor("SC-3", "APPROVED");
    await schedule(inv.id);
    await setInvoiceTerms(inv.id, { paymentTermsDays: 14, issueDate: "2026-12-01" }, s.finance.id);
    expect(await row(inv.id)).toMatchObject({ paymentStatus: "SCHEDULED", dueDate: "2026-12-15" });
  });
});
