import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { and, eq, sql } from "drizzle-orm";
import { db, pool } from "@/lib/db";
import {
  approvals,
  auditEvents,
  budgetReservations,
  budgets,
  integrationEvents,
  invoices,
  paymentFileItems,
  paymentFiles,
  supplierBankDetails,
  users,
} from "@/lib/db/schema";
import { createRequisitionWithLine, seedOrg, truncateAll } from "@/lib/testing/seed";
import { testIban } from "@/lib/testing/iban";
import {
  addReceipt,
  approveInvoice,
  createInvoice,
  createPurchaseOrder,
  decideApproval,
  matchInvoiceById,
  recordInvoicePayment,
  submitRequisition,
  type CreateInvoiceInput,
} from "@/lib/services/p2p";
import { voidCreditNote } from "@/lib/services/p2p/credit-notes";
import { getInvoice, getPurchaseOrder } from "@/lib/services/reads";
import { analyticsSummary } from "@/lib/services/analytics";
import { accrualsReport } from "@/lib/services/accruals";
import { loadOpenInvoices } from "@/lib/services/payables";
import { createPaymentFile, setPaymentFileStoreForTesting } from "@/lib/services/payment-files";
import { runWithToken } from "@/lib/services/actor-context";
import { createCsvConnector, eventToCsvRows } from "@/lib/integrations/csv";
import { clearConnectors, dispatchPendingEvents } from "@/lib/integrations/dispatch";
import { registerConfiguredConnectors } from "@/lib/integrations/registry";
import { todayIso } from "@/lib/timezone";
import { addDaysIso } from "@/domain/dates";

beforeEach(async () => {
  await truncateAll();
  process.env.PAYMENT_DEBTOR_NAME = "Hex Probe Buyer";
  process.env.PAYMENT_DEBTOR_IBAN = testIban("DE", "000000000000000002");
  const files = new Map<string, Buffer>();
  setPaymentFileStoreForTesting({
    put: async (content: Buffer) => {
      const key = crypto.randomUUID();
      files.set(key, content);
      return key;
    },
    get: async (key: string) => files.get(key)!,
    delete: async (key: string) => void files.delete(key),
  });
});
afterAll(() => pool.end());

type Org = Awaited<ReturnType<typeof seedOrg>>;
type Line = CreateInvoiceInput["lines"][number];
const REASON = "entered twice";

async function person(role: "ADMIN" | "FINANCE") {
  const [row] = await db
    .insert(users)
    .values({ name: `${role} ${crypto.randomUUID().slice(0, 4)}`, email: `${role}-${crypto.randomUUID()}@hex.test`, role })
    .returning();
  return row;
}

/** One new ADMIN per call: no person decides two steps of one invoice. */
async function approveFully(invoiceId: string) {
  for (let i = 0; i < 5; i++) {
    const who = await person("ADMIN");
    if ((await approveInvoice(invoiceId, who.id)).status === "APPROVED") return;
  }
  throw new Error("invoice did not reach APPROVED");
}

/** 10 received at 1999, invoiced, matched and approved. */
async function orderInvoice(service = false) {
  const s = await seedOrg();
  const req = await createRequisitionWithLine(s.requester.id, s.supplier.id, s.cc.id, 10, 1999);
  await submitRequisition(req.id, s.requester.id);
  const [approval] = await db.select().from(approvals);
  await decideApproval(approval.id, s.manager.id, "approve");
  const po = await createPurchaseOrder(req.id, s.manager.id);
  const [poLine] = (await db.execute(sql`SELECT id FROM po_lines WHERE purchase_order_id = ${po.purchaseOrderId}`)).rows as { id: string }[];
  if (service) await db.execute(sql`UPDATE po_lines SET kind = 'SERVICE' WHERE id = ${poLine.id}`);
  await addReceipt(po.purchaseOrderId, [service ? { poLineId: poLine.id, accepted: true, quantityReceived: 0 } : { poLineId: poLine.id, quantityReceived: 10 }], s.requester.id);
  const invoice = await createInvoice(
    {
      supplierId: s.supplier.id,
      purchaseOrderId: po.purchaseOrderId,
      number: "INV-1",
      lines: [service ? { poLineId: poLine.id, quantity: 1, unitPriceMinor: 19_990, amountMinor: 19_990, taxRateBps: 1900 } : { poLineId: poLine.id, quantity: 10, unitPriceMinor: 1999, taxRateBps: 1900 }],
    },
    s.finance.id,
  );
  await matchInvoiceById(invoice.id, s.finance.id);
  await approveInvoice(invoice.id, (await person("FINANCE")).id);
  return { s, orderId: po.purchaseOrderId, poLineId: poLine.id, invoice };
}

/** 30 000 on IT, approved, so its budget is consumed. */
async function noOrderInvoice() {
  const s = await seedOrg();
  const invoice = await createInvoice(
    {
      supplierId: s.supplier.id,
      number: "NP-1",
      currency: "EUR",
      issueDate: `${s.yearMonth}-15`,
      lines: [{ description: "Consulting", quantity: 3, unitPriceMinor: 10_000, costCenterId: s.cc.id, taxRateBps: 1900 }],
    },
    s.finance.id,
  );
  await approveFully(invoice.id);
  return { s, invoice };
}

const credit = (s: Org, creditedInvoiceId: string, lines: Line[]) =>
  createInvoice({ kind: "CREDIT_NOTE", creditedInvoiceId, supplierId: s.supplier.id, number: `CN-${crypto.randomUUID()}`, lines }, s.finance.id);
const goods = (poLineId: string, quantity: number): Line => ({ poLineId, quantity, unitPriceMinor: 1999, taxRateBps: 1900 });
const centerLine = (s: Org, amount: number): Line => ({ description: "Returned", quantity: 1, unitPriceMinor: amount, costCenterId: s.cc.id, taxRateBps: 1900 });

async function approvedNote(s: Org, creditedId: string, lines: Line[]) {
  const note = await credit(s, creditedId, lines);
  await matchInvoiceById(note.id, s.finance.id);
  await approveInvoice(note.id, (await person("FINANCE")).id);
  return note;
}

const row = async (id: string) => (await db.select().from(invoices).where(eq(invoices.id, id)))[0];
const auditOf = async (id: string, action: string) =>
  (await db.select().from(auditEvents).where(and(eq(auditEvents.entityId, id), eq(auditEvents.action, action))));
const events = async (type: string) => (await db.select().from(integrationEvents)).filter((e) => e.eventType === type);
const reservationsOf = async (invoiceId: string) => db.select().from(budgetReservations).where(eq(budgetReservations.invoiceId, invoiceId));

async function liveItem(s: Org, invoiceId: string, released = false) {
  const fileId = crypto.randomUUID();
  await db.insert(paymentFiles).values({ id: fileId, createdByUserId: s.finance.id, executionDate: todayIso(), currency: "EUR", totalMinor: 100, itemCount: 1, storageKey: "k", sha256: "h", sizeBytes: 1 });
  await db.insert(paymentFileItems).values({ id: crypto.randomUUID(), paymentFileId: fileId, invoiceId, amountMinor: 100, ibanLast4: "0001", ...(released ? { releasedAt: new Date(), releasedByUserId: s.finance.id, releaseReason: "wrong amount" } : {}) });
  await db.update(invoices).set({ paymentStatus: released ? "UNPAID" : "SCHEDULED" }).where(eq(invoices.id, invoiceId));
}

describe("voiding a credit note", () => {
  it("FINANCE voids an approved credit note with a reason", async () => {
    const { s, invoice, poLineId } = await orderInvoice();
    const note = await approvedNote(s, invoice.id, [goods(poLineId, 4)]);
    const voider = await person("FINANCE");
    expect(await voidCreditNote(note.id, { reason: `  ${REASON}  ` }, voider.id)).toEqual({ status: "VOIDED" });
    const after = await row(note.id);
    expect(after).toMatchObject({ status: "VOIDED", closedByUserId: voider.id, closeReason: REASON });
    expect(after.closedAt).not.toBeNull();
    const [log] = await auditOf(note.id, "VOIDED");
    expect(log.actorUserId).toBe(voider.id);
    expect(log.payload).toEqual({ from: "APPROVED", to: "VOIDED", reason: REASON, creditedInvoiceId: invoice.id });
    expect((await getInvoice(note.id)).status).toBe("VOIDED");
  });

  it("the approver of a credit note cannot void it", async () => {
    const { s, invoice, poLineId } = await orderInvoice();
    const note = await credit(s, invoice.id, [goods(poLineId, 4)]);
    await matchInvoiceById(note.id, s.finance.id);
    const approver = await person("FINANCE");
    await approveInvoice(note.id, approver.id);
    await expect(voidCreditNote(note.id, { reason: REASON }, approver.id)).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: "A credit note is voided by a second person, not by the one who approved it",
    });
    expect((await row(note.id)).status).toBe("APPROVED");
  });

  it("a credit note with no recorded approver can be voided and the audit says so", async () => {
    const { s, invoice, poLineId } = await orderInvoice();
    const note = await approvedNote(s, invoice.id, [goods(poLineId, 4)]);
    await db.update(invoices).set({ approvedByUserId: null }).where(eq(invoices.id, note.id));
    await voidCreditNote(note.id, { reason: REASON }, s.finance.id);
    const [log] = await auditOf(note.id, "VOIDED");
    expect(log.payload).toMatchObject({ approverUnknown: true });
  });

  it("a REQUESTER or MANAGER cannot void", async () => {
    const { s, invoice, poLineId } = await orderInvoice();
    const note = await approvedNote(s, invoice.id, [goods(poLineId, 4)]);
    for (const who of [s.requester, s.manager]) {
      await expect(voidCreditNote(note.id, { reason: REASON }, who.id)).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
    expect((await row(note.id)).status).toBe("APPROVED");
  });

  it("a void needs a reason of 1 to 500 characters", async () => {
    const { s, invoice, poLineId } = await orderInvoice();
    const note = await approvedNote(s, invoice.id, [goods(poLineId, 4)]);
    const voider = await person("ADMIN");
    for (const reason of ["", "   ", "x".repeat(501), undefined, 7]) {
      await expect(voidCreditNote(note.id, { reason: reason as string }, voider.id)).rejects.toMatchObject({ code: "VALIDATION" });
    }
    expect((await row(note.id)).status).toBe("APPROVED");
    await voidCreditNote(note.id, { reason: "x".repeat(500) }, voider.id);
    expect((await row(note.id)).closeReason).toHaveLength(500);
  });

  it("only an approved credit note can be voided", async () => {
    const { s, invoice, poLineId } = await orderInvoice();
    const voider = await person("FINANCE");
    const pending = await credit(s, invoice.id, [goods(poLineId, 2)]);
    await expect(voidCreditNote(pending.id, { reason: REASON }, voider.id)).rejects.toMatchObject({ code: "INVALID_STATE" });
    await matchInvoiceById(pending.id, s.finance.id);
    await expect(voidCreditNote(pending.id, { reason: REASON }, voider.id)).rejects.toMatchObject({ code: "INVALID_STATE" });
    await expect(voidCreditNote(invoice.id, { reason: REASON }, voider.id)).rejects.toMatchObject({ code: "INVALID_STATE" });
    await expect(voidCreditNote(crypto.randomUUID(), { reason: REASON }, voider.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(await events("CREDIT_NOTE_VOIDED")).toHaveLength(0);
  });

  it("a voided note stops counting toward the credit cap of its invoice", async () => {
    const { s, invoice, poLineId } = await orderInvoice();
    const first = await approvedNote(s, invoice.id, [goods(poLineId, 6)]);
    const second = await credit(s, invoice.id, [goods(poLineId, 6)]);
    expect((await matchInvoiceById(second.id, s.finance.id)).status).toBe("EXCEPTION");
    await voidCreditNote(first.id, { reason: REASON }, (await person("ADMIN")).id);
    expect((await matchInvoiceById(second.id, s.finance.id)).status).toBe("MATCHED");
  });

  it("a voided note frees nothing twice: the order line shows the invoiced quantity again", async () => {
    const { s, orderId, invoice, poLineId } = await orderInvoice();
    const note = await approvedNote(s, invoice.id, [goods(poLineId, 4)]);
    expect((await getPurchaseOrder(orderId)).lines[0].quantityInvoiced).toBe(6);
    await voidCreditNote(note.id, { reason: REASON }, (await person("ADMIN")).id);
    expect((await getPurchaseOrder(orderId)).lines[0].quantityInvoiced).toBe(10);
  });

  it("amountInvoicedMinor of the order counts the credited amount again", async () => {
    const { s, orderId, invoice, poLineId } = await orderInvoice(true);
    const note = await approvedNote(s, invoice.id, [{ poLineId, quantity: 1, unitPriceMinor: 5_000 }]);
    expect((await getPurchaseOrder(orderId)).lines[0].amountInvoicedMinor).toBe(14_990);
    await voidCreditNote(note.id, { reason: REASON }, (await person("ADMIN")).id);
    expect((await getPurchaseOrder(orderId)).lines[0].amountInvoicedMinor).toBe(19_990);
  });

  it("the open amount of the credited invoice is back in the aging report", async () => {
    const { s, invoice, poLineId } = await orderInvoice();
    const open = async () => (await loadOpenInvoices(db)).items.find((i) => i.id === invoice.id)!.openMinor;
    const before = await open();
    const note = await approvedNote(s, invoice.id, [goods(poLineId, 4)]);
    expect(await open()).toBeLessThan(before);
    await voidCreditNote(note.id, { reason: REASON }, (await person("ADMIN")).id);
    expect(await open()).toBe(before);
    expect((await getInvoice(invoice.id)).creditedMinor).toBe(0);
  });

  it("a void is refused while the credited invoice is in a live payment file", async () => {
    const { s, invoice, poLineId } = await orderInvoice();
    const note = await approvedNote(s, invoice.id, [goods(poLineId, 4)]);
    await liveItem(s, invoice.id);
    const voider = await person("ADMIN");
    await expect(voidCreditNote(note.id, { reason: REASON }, voider.id)).rejects.toMatchObject({
      code: "INVALID_STATE",
      message: expect.stringContaining("Release the invoice from its payment file first"),
    });
    expect((await row(note.id)).status).toBe("APPROVED");
    expect(await events("CREDIT_NOTE_VOIDED")).toHaveLength(0);
    expect(await auditOf(note.id, "VOIDED")).toHaveLength(0);
  });

  it("a live item in a file that is not cancelled refuses the void of a PAID, not SCHEDULED, invoice", async () => {
    const { s, invoice, poLineId } = await orderInvoice();
    const note = await approvedNote(s, invoice.id, [goods(poLineId, 4)]);
    await liveItem(s, invoice.id);
    await db.update(invoices).set({ paymentStatus: "PAID", paidOn: todayIso() }).where(eq(invoices.id, invoice.id));
    await expect(voidCreditNote(note.id, { reason: REASON }, (await person("ADMIN")).id)).rejects.toMatchObject({
      code: "INVALID_STATE",
      message: expect.stringContaining("Release the invoice from its payment file first"),
    });
    expect((await row(note.id)).status).toBe("APPROVED");
  });

  it("an unreleased item in a cancelled file does not block the void of an UNPAID invoice", async () => {
    const { s, invoice, poLineId } = await orderInvoice();
    const note = await approvedNote(s, invoice.id, [goods(poLineId, 4)]);
    await liveItem(s, invoice.id);
    await db.update(paymentFiles).set({ cancelledAt: new Date(), cancelledByUserId: s.finance.id });
    await db.update(invoices).set({ paymentStatus: "UNPAID" }).where(eq(invoices.id, invoice.id));
    await voidCreditNote(note.id, { reason: REASON }, (await person("ADMIN")).id);
    expect((await row(note.id)).status).toBe("VOIDED");
  });

  it("openMinor, analytics spend and received-not-invoiced return to their values before the note", async () => {
    const { s, invoice, poLineId } = await orderInvoice();
    const seen = async () => ({
      open: (await getInvoice(invoice.id)).openMinor,
      spend: (await analyticsSummary()).totals[0].totalMinor,
      notInvoiced: (await accrualsReport({ groupBy: "supplier" })).totals[0]?.receivedNotInvoicedMinor ?? 0,
    });
    const before = await seen();
    const note = await approvedNote(s, invoice.id, [goods(poLineId, 4)]);
    const during = await seen();
    expect(during.open).toBeLessThan(before.open!);
    expect(during.spend).toBe(before.spend - 7_996);
    expect(during.notInvoiced).toBe(before.notInvoiced + 7_996);
    await voidCreditNote(note.id, { reason: REASON }, (await person("ADMIN")).id);
    expect(await seen()).toEqual(before);
  });

  it("a void is allowed after the invoice is released from the file", async () => {
    const { s, invoice, poLineId } = await orderInvoice();
    const note = await approvedNote(s, invoice.id, [goods(poLineId, 4)]);
    await liveItem(s, invoice.id, true);
    await voidCreditNote(note.id, { reason: REASON }, (await person("ADMIN")).id);
    expect((await row(note.id)).status).toBe("VOIDED");
  });

  it("a void is refused when the freed order quantity was invoiced again", async () => {
    const { s, orderId, invoice, poLineId } = await orderInvoice();
    const note = await approvedNote(s, invoice.id, [goods(poLineId, 4)]);
    const again = await createInvoice({ supplierId: s.supplier.id, purchaseOrderId: orderId, number: "INV-2", lines: [goods(poLineId, 4)] }, s.finance.id);
    expect((await matchInvoiceById(again.id, s.finance.id)).status).toBe("MATCHED");
    await approveInvoice(again.id, (await person("FINANCE")).id);
    await expect(voidCreditNote(note.id, { reason: REASON }, (await person("ADMIN")).id)).rejects.toMatchObject({
      code: "INVALID_STATE",
      message: expect.stringContaining("The order quantity this credit note freed has been invoiced again"),
    });
    expect((await row(note.id)).status).toBe("APPROVED");
    expect(await events("CREDIT_NOTE_VOIDED")).toHaveLength(0);
  });

  it("a void takes the returned budget again", async () => {
    const { s, invoice } = await noOrderInvoice();
    const note = await approvedNote(s, invoice.id, [centerLine(s, 10_000)]);
    expect((await reservationsOf(note.id)).map((r) => r.amountMinor)).toEqual([-10_000]);
    const sum = async () => Number((await db.execute(sql`SELECT COALESCE(SUM(amount_minor),0) AS t FROM budget_reservations`)).rows[0].t);
    expect(await sum()).toBe(20_000);
    await voidCreditNote(note.id, { reason: REASON }, (await person("ADMIN")).id);
    expect(await reservationsOf(note.id)).toHaveLength(0);
    expect((await reservationsOf(invoice.id)).map((r) => r.amountMinor)).toEqual([30_000]);
    expect(await sum()).toBe(30_000);
  });

  it("a void is refused with BUDGET_EXCEEDED when the returned budget was spent", async () => {
    const { s, invoice } = await noOrderInvoice();
    const note = await approvedNote(s, invoice.id, [centerLine(s, 10_000)]);
    await db.update(budgets).set({ budgetedMinor: 20_000 }).where(eq(budgets.costCenterId, s.cc.id));
    await expect(voidCreditNote(note.id, { reason: REASON }, (await person("ADMIN")).id)).rejects.toMatchObject({ code: "BUDGET_EXCEEDED" });
    expect((await row(note.id)).status).toBe("APPROVED");
    expect((await reservationsOf(note.id)).map((r) => r.amountMinor)).toEqual([-10_000]);
    expect(await events("CREDIT_NOTE_VOIDED")).toHaveLength(0);
  });

  it("a void checks the budget the note's own rows sit on, even when that budget is archived", async () => {
    const { s, invoice } = await noOrderInvoice();
    const note = await approvedNote(s, invoice.id, [centerLine(s, 10_000)]);
    await db.update(budgets).set({ archivedAt: new Date() }).where(eq(budgets.costCenterId, s.cc.id));
    await voidCreditNote(note.id, { reason: REASON }, (await person("ADMIN")).id);
    expect((await row(note.id)).status).toBe("VOIDED");
  });

  it("a void is refused with BUDGET_EXCEEDED on an archived budget whose returned amount was spent", async () => {
    const { s, invoice } = await noOrderInvoice();
    const note = await approvedNote(s, invoice.id, [centerLine(s, 10_000)]);
    await db.update(budgets).set({ archivedAt: new Date(), budgetedMinor: 20_000 }).where(eq(budgets.costCenterId, s.cc.id));
    await expect(voidCreditNote(note.id, { reason: REASON }, (await person("ADMIN")).id)).rejects.toMatchObject({ code: "BUDGET_EXCEEDED" });
  });

  it("a void is refused with INVALID_STATE, not a crash, when the budget is in another currency", async () => {
    const { s, invoice } = await noOrderInvoice();
    const note = await approvedNote(s, invoice.id, [centerLine(s, 10_000)]);
    await db.update(budgets).set({ currency: "USD" }).where(eq(budgets.costCenterId, s.cc.id));
    await expect(voidCreditNote(note.id, { reason: REASON }, (await person("ADMIN")).id)).rejects.toMatchObject({ code: "INVALID_STATE" });
    expect((await row(note.id)).status).toBe("APPROVED");
    expect(await reservationsOf(note.id)).toHaveLength(1);
  });

  it("a void on a paid invoice with no payment file is allowed and audited", async () => {
    const { s, invoice, poLineId } = await orderInvoice();
    const note = await approvedNote(s, invoice.id, [goods(poLineId, 4)]);
    await recordInvoicePayment(invoice.id, todayIso(), s.finance.id);
    await voidCreditNote(note.id, { reason: REASON }, (await person("ADMIN")).id);
    const [log] = await auditOf(note.id, "VOIDED");
    expect(log.payload).toMatchObject({ creditedInvoicePaid: true, creditedInvoiceId: invoice.id });
  });

  it("a voided credit note cannot be approved, matched, rejected or voided again", async () => {
    const { s, invoice, poLineId } = await orderInvoice();
    const note = await approvedNote(s, invoice.id, [goods(poLineId, 4)]);
    const voider = await person("ADMIN");
    await voidCreditNote(note.id, { reason: REASON }, voider.id);
    await expect(approveInvoice(note.id, voider.id)).rejects.toMatchObject({ code: "INVALID_STATE" });
    await expect(matchInvoiceById(note.id, voider.id)).rejects.toMatchObject({ code: "INVALID_STATE" });
    await expect(voidCreditNote(note.id, { reason: REASON }, voider.id)).rejects.toMatchObject({ code: "INVALID_STATE" });
    expect((await row(note.id)).status).toBe("VOIDED");
  });

  it("a new credit note can reuse the number of a voided one", async () => {
    const { s, invoice, poLineId } = await orderInvoice();
    const note = await approvedNote(s, invoice.id, [goods(poLineId, 4)]);
    await voidCreditNote(note.id, { reason: REASON }, (await person("ADMIN")).id);
    const again = await createInvoice({ kind: "CREDIT_NOTE", creditedInvoiceId: invoice.id, supplierId: s.supplier.id, number: note.number, lines: [goods(poLineId, 4)] }, s.finance.id);
    expect(again.number).toBe(note.number);
  });

  it("every API token is refused on void, legacy:full included", async () => {
    const { s, invoice, poLineId } = await orderInvoice();
    const note = await approvedNote(s, invoice.id, [goods(poLineId, 4)]);
    const voider = await person("ADMIN");
    for (const kind of ["user", "agent", "legacy"] as const) {
      const token = { id: "t", kind, label: kind === "legacy" ? "legacy:full" : null } as never;
      await expect(runWithToken(token, () => voidCreditNote(note.id, { reason: REASON }, voider.id))).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
    expect((await row(note.id)).status).toBe("APPROVED");
  });

  it("a void emits CREDIT_NOTE_VOIDED with the fields of the approval event", async () => {
    const { s, invoice, poLineId } = await orderInvoice();
    const note = await approvedNote(s, invoice.id, [goods(poLineId, 4)]);
    await voidCreditNote(note.id, { reason: REASON }, (await person("ADMIN")).id);
    const [event] = await events("CREDIT_NOTE_VOIDED");
    expect(event.payload).toMatchObject({ creditNoteId: note.id, creditNoteNumber: note.number, creditedInvoiceId: invoice.id, currency: "EUR" });
    expect(typeof (event.payload as { totalMinor: unknown }).totalMinor).toBe("number");
  });

  it("a MANAGER cannot tell an unknown credit note from a known one on void", async () => {
    const { s, invoice, poLineId } = await orderInvoice();
    const note = await approvedNote(s, invoice.id, [goods(poLineId, 4)]);
    const known = await voidCreditNote(note.id, { reason: REASON }, s.manager.id).catch((e) => e);
    const unknown = await voidCreditNote(crypto.randomUUID(), { reason: REASON }, s.manager.id).catch((e) => e);
    expect(known).toMatchObject({ code: "FORBIDDEN" });
    expect(unknown).toMatchObject({ code: known.code, message: known.message });
  });

  it("the budget currency is read under the lock", async () => {
    const { s, invoice } = await noOrderInvoice();
    const note = await approvedNote(s, invoice.id, [centerLine(s, 10_000)]);
    const voider = await person("ADMIN");
    const holder = await pool.connect();
    try {
      await holder.query("BEGIN");
      await holder.query("SELECT id FROM budgets WHERE cost_center_id = $1 FOR UPDATE", [s.cc.id]);
      const pending = voidCreditNote(note.id, { reason: REASON }, voider.id).catch((e) => e);
      for (let i = 0; i < 100; i++) {
        const waiting = await holder.query("SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'");
        if (waiting.rowCount) break;
        await new Promise((r) => setTimeout(r, 50));
      }
      await holder.query("UPDATE budgets SET currency = 'USD' WHERE cost_center_id = $1", [s.cc.id]);
      await holder.query("COMMIT");
      expect(await pending).toMatchObject({ code: "INVALID_STATE" });
    } finally {
      holder.release();
    }
    expect((await row(note.id)).status).toBe("APPROVED");
  });
});

describe("the CSV reversal row", () => {
  let dir: string;
  const day = () => new Date("2026-12-20T10:00:00Z");
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "hx-void-csv-"));
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    clearConnectors();
    await rm(dir, { recursive: true, force: true });
  });

  async function voidedNote() {
    const { s, invoice, poLineId } = await orderInvoice();
    const note = await approvedNote(s, invoice.id, [goods(poLineId, 4)]);
    await voidCreditNote(note.id, { reason: REASON }, (await person("ADMIN")).id);
    const [approved] = await events("CREDIT_NOTE_APPROVED");
    const [voided] = await events("CREDIT_NOTE_VOIDED");
    return { note, invoice, approved, voided };
  }
  const asEvent = (e: { id: string; eventType: string; payload: unknown }) => ({ id: e.id, type: e.eventType as "CREDIT_NOTE_VOIDED", payload: e.payload as Record<string, unknown> });

  it("a void event becomes one CSV row with record type CREDIT_NOTE_VOID", async () => {
    const { note, invoice, approved, voided } = await voidedNote();
    const rows = eventToCsvRows(asEvent(voided));
    expect(rows).toHaveLength(1);
    const [approvedRow] = eventToCsvRows(asEvent(approved));
    expect(rows[0]).toEqual({ ...approvedRow, event_id: voided.id, record_type: "CREDIT_NOTE_VOID" });
    expect(rows[0]).toMatchObject({ reference: note.id, invoice_number: note.number, credited_invoice: invoice.number });
    expect(Number(rows[0].total_minor)).toBeGreaterThan(0);
  });

  it("the CSV connector takes CREDIT_NOTE_VOIDED and writes its own file", async () => {
    const { voided } = await voidedNote();
    const connector = createCsvConnector({ dir, now: day });
    expect(connector.handles).toContain("CREDIT_NOTE_VOIDED");
    expect(await connector.deliver(asEvent(voided))).toMatchObject({ ok: true });
    expect(await readdir(dir)).toEqual(["CREDIT_NOTE_VOIDED-2026-12-20.csv"]);
    const lines = (await readFile(join(dir, "CREDIT_NOTE_VOIDED-2026-12-20.csv"), "utf8")).trim().split("\n");
    expect(lines).toHaveLength(2);
    expect(lines[1]).toContain(`${voided.id},CREDIT_NOTE_VOID,`);
  });

  it("the credit note file of the same day is unchanged by a void", async () => {
    const { approved, voided } = await voidedNote();
    const connector = createCsvConnector({ dir, now: day });
    await connector.deliver(asEvent(approved));
    const file = join(dir, "CREDIT_NOTE_APPROVED-2026-12-20.csv");
    const before = await readFile(file, "utf8");
    expect(await connector.deliver(asEvent(voided))).toMatchObject({ ok: true });
    expect(await readFile(file, "utf8")).toBe(before);
    expect(before).not.toContain("CREDIT_NOTE_VOID");
  });

  it("the webhook and the CSV connector both handle the void event", async () => {
    const fetchMock = vi.fn(async () => new Response("ok", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    vi.stubEnv("INTEGRATION_WEBHOOK_URL", "https://example.test/hook");
    vi.stubEnv("INTEGRATION_CSV_DIR", dir);
    const { voided } = await voidedNote();
    registerConfiguredConnectors();
    await dispatchPendingEvents();
    expect(fetchMock.mock.calls.some((c) => JSON.stringify(c).includes(voided.id))).toBe(true);
    expect((await readdir(dir)).some((f) => f.startsWith("CREDIT_NOTE_VOIDED-"))).toBe(true);
  });
});

describe("races", () => {
  it("a void and a payment file export of the credited invoice started together leave a consistent state", async () => {
    for (let round = 0; round < 20; round++) {
      await truncateAll();
      const { s, invoice, poLineId } = await orderInvoice();
      const openOf = async () => (await loadOpenInvoices(db)).items.find((i) => i.id === invoice.id)!.openMinor;
      const full = await openOf();
      const note = await approvedNote(s, invoice.id, [goods(poLineId, 4)]);
      const reduced = await openOf();
      expect(reduced).toBeLessThan(full);
      const admin = await person("ADMIN");
      await db.insert(supplierBankDetails).values({ supplierId: s.supplier.id, iban: testIban("DE", "000000000000000001"), changedByUserId: s.finance.id, confirmedByUserId: admin.id, confirmedAt: new Date() });
      const [v, e] = await Promise.allSettled([
        voidCreditNote(note.id, { reason: REASON }, (await person("ADMIN")).id),
        createPaymentFile({ invoiceIds: [invoice.id], executionDate: addDaysIso(todayIso(), 3) }, admin.id),
      ]);
      const items = await db.select().from(paymentFileItems);
      expect(e.status).toBe("fulfilled");
      expect(items).toHaveLength(1);
      if ((await row(note.id)).status === "VOIDED") {
        expect(v.status).toBe("fulfilled");
        expect(items[0].amountMinor).toBe(full);
      } else {
        expect(v.status).toBe("rejected");
        expect(items[0].amountMinor).toBe(reduced);
      }
    }
  }, 120_000);

  it("two voids started together: exactly one wins", async () => {
    const { s, invoice, poLineId } = await orderInvoice();
    const note = await approvedNote(s, invoice.id, [goods(poLineId, 4)]);
    const [a, b] = [await person("ADMIN"), await person("FINANCE")];
    const results = await Promise.allSettled([
      voidCreditNote(note.id, { reason: "first" }, a.id),
      voidCreditNote(note.id, { reason: "second" }, b.id),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(results.find((r) => r.status === "rejected")).toMatchObject({ reason: { code: "INVALID_STATE" } });
    expect(await auditOf(note.id, "VOIDED")).toHaveLength(1);
    expect(await events("CREDIT_NOTE_VOIDED")).toHaveLength(1);
  });
});
