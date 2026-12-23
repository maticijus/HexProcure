import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import { db, pool } from "@/lib/db";
import { approvals, invoices, users } from "@/lib/db/schema";
import { createRequisitionWithLine, seedOrg, truncateAll } from "@/lib/testing/seed";
import { addReceipt, approveInvoice, createInvoice, createPurchaseOrder, decideApproval, matchInvoiceById, submitRequisition } from "@/lib/services/p2p";
import { getInvoice } from "@/lib/services/reads";
import { applyRuleTemplate, editRule, getActiveRuleSet } from "./invoice-rule-sets";
import { assertNotBlocked, ruleCheckFor, ruleCheckForInvoiceId } from "./invoice-rules-check";

beforeEach(truncateAll);
afterAll(() => pool.end());

async function admin() {
  const [u] = await db.insert(users).values({ name: "Ada", email: `ada-${crypto.randomUUID()}@hex.test`, role: "ADMIN" }).returning();
  return u;
}

async function setLevel(adminId: string, key: string, level: "WARN" | "BLOCK") {
  const set = await getActiveRuleSet(adminId);
  await editRule(key, { version: set!.version, level }, adminId);
}

/** A MATCHED invoice for an order, no due date. */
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
    { supplierId: s.supplier.id, purchaseOrderId: po.purchaseOrderId, number: "INV-1", lines: [{ poLineId: poLine.id, quantity: 10, unitPriceMinor: 1999, taxRateBps: 1900 }] },
    s.finance.id,
  );
  await matchInvoiceById(invoice.id, s.finance.id);
  return { s, invoice, poLineId: poLine.id };
}

async function noOrderInvoice(quantity = 3, extraLines: { description: string; taxRateBps: number | null }[] = []) {
  const s = await seedOrg();
  const invoice = await createInvoice(
    {
      supplierId: s.supplier.id,
      number: "NP-1",
      currency: "EUR",
      issueDate: `${s.yearMonth}-15`,
      lines: [
        { description: "Consulting", quantity, unitPriceMinor: 10_000, costCenterId: s.cc.id, taxRateBps: 1900 },
        ...extraLines.map((l) => ({ ...l, quantity: 1, unitPriceMinor: 1, costCenterId: s.cc.id })),
      ],
    },
    s.finance.id,
  );
  return { s, invoice };
}

const code = (p: Promise<unknown>) => p.then(() => "OK", (e: { code?: string; message?: string }) => `${e.code}:${e.message?.includes("INVOICE_RULE_BLOCK")}`);


/** The person who enters a document cannot approve it, so the approver is a second FINANCE user. */
async function financeTwo() {
  const [row] = await db
    .insert(users)
    .values({ name: "Finn Finance", email: `finn-${crypto.randomUUID()}@hex.test`, role: "FINANCE" })
    .returning();
  return row;
}

describe("the rule check in the flow", () => {
  it("with no active rule set the invoice read has ruleCheck null", async () => {
    const { invoice } = await orderInvoice();
    expect((await getInvoice(invoice.id)).ruleCheck).toBeNull();
  });

  it("with no active rule set the approval runs one rule query and no more", async () => {
    let selects = 0;
    const fake = { select: () => { selects += 1; return { from: () => ({ where: async () => [] }) }; } };
    await assertNotBlocked(fake as never, { id: "x", kind: "INVOICE", status: "MATCHED", number: "N", issueDate: null, dueDate: null, currency: "EUR", statedTaxMinor: null });
    expect(selects).toBe(1);
  });

  it("a WARN rule that fails is listed with key and label", async () => {
    const a = await admin();
    const { invoice } = await orderInvoice();
    await applyRuleTemplate("uk", { replace: false }, a.id);
    const rc = (await getInvoice(invoice.id)).ruleCheck!;
    const hit = rc.results.find((r) => r.key === "uk.due_date");
    expect(hit).toMatchObject({ level: "WARN", label: expect.stringContaining("due date") });
    expect(rc.blocked).toBe(false);
    expect(rc.ruleSet.templateKey).toBe("uk");
  });

  it("an OFF rule and a rule that needs a field are not listed", async () => {
    const a = await admin();
    const { invoice } = await orderInvoice();
    await applyRuleTemplate("uk", { replace: false }, a.id);
    const keys = (await getInvoice(invoice.id)).ruleCheck!.results.map((r) => r.key);
    expect(keys).not.toContain("uk.supplier_vat_number");
    expect(keys).not.toContain("uk.time_of_supply");
  });

  it("a BLOCK rule stops the approval of an invoice with an order", async () => {
    const a = await admin();
    const { invoice } = await orderInvoice();
    const second = await financeTwo();
    await applyRuleTemplate("uk", { replace: false }, a.id);
    await setLevel(a.id, "uk.due_date", "BLOCK");
    expect(await code(approveInvoice(invoice.id, second.id))).toBe("INVALID_STATE:true");
    expect((await db.select().from(invoices).where(eq(invoices.id, invoice.id)))[0].status).toBe("MATCHED");
    await expect(approveInvoice(invoice.id, second.id)).rejects.toMatchObject({ details: { rule: "INVOICE_RULE_BLOCK", ruleKeys: ["uk.due_date"] } });
  });

  it("the approval goes through after the due date is filled", async () => {
    const a = await admin();
    const { invoice } = await orderInvoice();
    await applyRuleTemplate("uk", { replace: false }, a.id);
    await setLevel(a.id, "uk.due_date", "BLOCK");
    await db.update(invoices).set({ dueDate: "2099-01-31" }).where(eq(invoices.id, invoice.id));
    expect((await approveInvoice(invoice.id, (await financeTwo()).id)).status).toBe("APPROVED");
  });

  it("the approval goes through after an ADMIN lowers the rule", async () => {
    const a = await admin();
    const { s, invoice } = await orderInvoice();
    await applyRuleTemplate("uk", { replace: false }, a.id);
    await setLevel(a.id, "uk.due_date", "BLOCK");
    expect(await code(approveInvoice(invoice.id, s.finance.id))).toBe("INVALID_STATE:true");
    await setLevel(a.id, "uk.due_date", "WARN");
    expect((await approveInvoice(invoice.id, (await financeTwo()).id)).status).toBe("APPROVED");
  });

  it("a BLOCK rule stops the first and the last step of an invoice without an order", async () => {
    const a = await admin();
    const { invoice } = await noOrderInvoice(5);
    await applyRuleTemplate("uk", { replace: false }, a.id);
    let steps = 0;
    for (let i = 0; i < 6; i++) {
      const who = await admin();
      await setLevel(a.id, "uk.due_date", "BLOCK");
      expect(await code(approveInvoice(invoice.id, who.id))).toBe("INVALID_STATE:true");
      await setLevel(a.id, "uk.due_date", "WARN");
      steps += 1;
      if ((await approveInvoice(invoice.id, who.id)).status === "APPROVED") break;
    }
    expect(steps).toBe(2);
    expect((await db.select().from(invoices).where(eq(invoices.id, invoice.id)))[0].status).toBe("APPROVED");
  });

  it("with no active rule set the id helper runs one query and no more", async () => {
    let selects = 0;
    const fake = { select: () => { selects += 1; return { from: () => ({ where: async () => [] }) }; } };
    expect(await ruleCheckForInvoiceId(fake as never, "x")).toBeNull();
    expect(selects).toBe(1);
  });

  it("the line numbers of the id helper equal those of the invoice read", async () => {
    const a = await admin();
    const { invoice } = await noOrderInvoice(3, [{ description: "Aardvark", taxRateBps: null }]);
    await applyRuleTemplate("uk", { replace: false }, a.id);
    const page = (await getInvoice(invoice.id)).ruleCheck!;
    const mine = (await ruleCheckForInvoiceId(db, invoice.id))!;
    const lines = (rc: typeof page) => rc.results.find((r) => r.key === "uk.line_quantity_rate")?.lines;
    expect(lines(page)).toEqual([1]);
    expect(lines(mine)).toEqual(lines(page));
  });

  it("a credit note is not checked", async () => {
    const a = await admin();
    const { s, invoice, poLineId } = await orderInvoice();
    await applyRuleTemplate("uk", { replace: false }, a.id);
    await approveInvoice(invoice.id, (await financeTwo()).id);
    const note = await createInvoice({ kind: "CREDIT_NOTE", creditedInvoiceId: invoice.id, supplierId: s.supplier.id, number: "CN-1", lines: [{ poLineId, quantity: 2, unitPriceMinor: 1999, taxRateBps: 1900 }] }, s.finance.id);
    await setLevel(a.id, "uk.due_date", "BLOCK");
    expect((await getInvoice(note.id)).ruleCheck).toBeNull();
    await matchInvoiceById(note.id, s.finance.id);
    expect((await approveInvoice(note.id, (await financeTwo()).id)).status).toBe("APPROVED");
  });

  it("an approved invoice has ruleCheck null", async () => {
    const a = await admin();
    const { invoice } = await orderInvoice();
    await applyRuleTemplate("uk", { replace: false }, a.id);
    await approveInvoice(invoice.id, (await financeTwo()).id);
    expect((await getInvoice(invoice.id)).ruleCheck).toBeNull();
  });

  it("ruleCheckFor answers null for a document that is not an open invoice", async () => {
    const base = { number: "N", issueDate: null, dueDate: null, currency: "EUR", statedTaxMinor: null };
    expect(await ruleCheckFor(db, { ...base, kind: "CREDIT_NOTE", status: "MATCHED" }, [])).toBeNull();
    expect(await ruleCheckFor(db, { ...base, kind: "INVOICE", status: "REJECTED" }, [])).toBeNull();
  });

  it("every member of the invoice read of the base is still there", async () => {
    const { invoice } = await orderInvoice();
    const read = await getInvoice(invoice.id);
    const members = ["id", "number", "kind", "creditedInvoiceId", "creditedInvoiceNumber", "creditedMinor", "openMinor", "openNetMinor", "openGrossMinor", "openTaxKnown", "status", "currency", "createdAt", "supplierId", "supplier", "purchaseOrderId", "totalMinor", "taxMinor", "grossMinor", "statedTaxMinor", "taxDifferenceMinor", "enteredBy", "approvedBy", "closedAt", "closedBy", "closeReason", "issueDate", "dueDate", "paymentTermsDays", "paymentStatus", "paidOn", "exceptions", "lines", "approvalSteps"];
    for (const m of members) expect(read, m).toHaveProperty(m);
  });
});
