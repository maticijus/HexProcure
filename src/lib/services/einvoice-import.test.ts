import { eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { EINVOICE_RULES, EInvoiceRefusal, type EInvoiceDraft } from "@/domain/einvoice";
import { EInvoicePdfRefusal, PDF_EINVOICE_RULES, PDF_REFUSALS } from "@/domain/einvoice-pdf";
import { db, pool } from "@/lib/db";
import { invoices, purchaseOrders, suppliers } from "@/lib/db/schema";
import { en } from "@/lib/i18n/en";
import { seedReadFixture } from "@/lib/testing/read-fixture";
import { truncateAll } from "@/lib/testing/seed";
import { einvoiceRefusalText, proposeEInvoiceLinks } from "./einvoice-import";

beforeEach(truncateAll);
afterAll(() => pool.end());

const draft = (over: Partial<EInvoiceDraft> = {}): EInvoiceDraft => ({
  format: "UBL",
  kind: "INVOICE",
  number: "FX-1",
  issueDate: "2026-11-02",
  dueDate: null,
  currency: "EUR",
  supplierName: null,
  supplierTaxId: null,
  buyerName: null,
  orderReference: null,
  creditedInvoiceNumber: null,
  statedNetMinor: null,
  statedTaxMinor: null,
  statedGrossMinor: null,
  allowanceTotalMinor: 0,
  chargeTotalMinor: 0,
  lines: [],
  warnings: [],
  ...over,
});

const none = { supplierId: null, purchaseOrderId: null, creditedInvoiceId: null, warnings: [] };

describe("einvoice refusal sentences", () => {
  it("every refusal rule has a catalog sentence", () => {
    const missing = EINVOICE_RULES.filter((rule) => !(`invoices.einvoice_refusal_${rule}` in en));
    expect(missing).toEqual([]);
  });

  it("every PDF refusal rule has a catalog sentence equal to its fixed sentence", () => {
    expect(PDF_EINVOICE_RULES).toHaveLength(8);
    for (const rule of PDF_EINVOICE_RULES) {
      expect(en[`invoices.einvoice_refusal_${rule}` as keyof typeof en]).toBe(PDF_REFUSALS[rule]);
      expect(einvoiceRefusalText(new EInvoicePdfRefusal(rule))).toBe(PDF_REFUSALS[rule]);
    }
  });

  it("the processing instruction sentence names a stylesheet line", () => {
    const text = einvoiceRefusalText(new EInvoiceRefusal("PROCESSING_INSTRUCTION"));
    expect(text).toContain("Processing instructions");
    expect(text).toContain("stylesheet");
  });
});

describe("proposeEInvoiceLinks", () => {
  it("the supplier is proposed by exact name and never created", async () => {
    const f = await seedReadFixture();
    const hit = await proposeEInvoiceLinks(draft({ supplierName: `  ${f.supplier.name.toUpperCase()} ` }));
    expect(hit).toEqual({ ...none, supplierId: f.supplier.id });
    expect(await proposeEInvoiceLinks(draft({ supplierName: `${f.supplier.name} Ltd` }))).toEqual(none);
    await db.update(suppliers).set({ archivedAt: new Date() }).where(eq(suppliers.id, f.supplier.id));
    expect(await proposeEInvoiceLinks(draft({ supplierName: f.supplier.name }))).toEqual(none);
    expect(await db.select().from(suppliers)).toHaveLength(1);
  });

  it("an order reference that is the id of an open order proposes that order and its supplier", async () => {
    const f = await seedReadFixture();
    const same = await proposeEInvoiceLinks(draft({ orderReference: f.po.id, supplierName: f.supplier.name }));
    expect(same).toEqual({ ...none, supplierId: f.supplier.id, purchaseOrderId: f.po.id });
    const other = await proposeEInvoiceLinks(draft({ orderReference: f.po.id, supplierName: "Someone Else" }));
    expect(other).toEqual({ ...same, warnings: [{ code: "SUPPLIER_NAME_DIFFERS" }] });
  });

  it("a file in another currency than the referenced order is refused by name", async () => {
    const f = await seedReadFixture();
    await expect(proposeEInvoiceLinks(draft({ orderReference: f.po.id, currency: "USD" }))).rejects.toMatchObject({
      rule: "CURRENCY_MISMATCH_ORDER",
    });
  });

  it("a document without an order reference proposes no order", async () => {
    const f = await seedReadFixture();
    for (const orderReference of [null, "PO-17", f.po.id.slice(0, 8), crypto.randomUUID()]) {
      expect(await proposeEInvoiceLinks(draft({ orderReference }))).toEqual(none);
    }
    await db.update(purchaseOrders).set({ status: "CANCELLED" }).where(eq(purchaseOrders.id, f.po.id));
    expect(await proposeEInvoiceLinks(draft({ orderReference: f.po.id }))).toEqual(none);
  });

  const creditNote = (name: string, number: string | null, over: Partial<EInvoiceDraft> = {}) =>
    draft({ kind: "CREDIT_NOTE", supplierName: name, creditedInvoiceNumber: number, ...over });

  const approve = (id: string) => db.update(invoices).set({ status: "APPROVED" }).where(eq(invoices.id, id));

  it("an imported credit note proposes the credited invoice by supplier and number", async () => {
    const f = await seedReadFixture();
    await approve(f.invoice.id);
    const proposals = await proposeEInvoiceLinks(creditNote(f.supplier.name, "INV-1", { orderReference: f.po.id }));
    expect(proposals).toEqual({ ...none, supplierId: f.supplier.id, creditedInvoiceId: f.invoice.id });
    await expect(proposeEInvoiceLinks(creditNote(f.supplier.name, "INV-1", { currency: "USD" }))).rejects.toMatchObject({
      rule: "CURRENCY_MISMATCH_CREDITED_INVOICE",
    });
  });

  it("a credit note whose invoice is not found or not APPROVED proposes none and says why", async () => {
    const f = await seedReadFixture();
    const warningsOf = async (name: string, number: string | null) => {
      const proposals = await proposeEInvoiceLinks(creditNote(name, number));
      expect(proposals.creditedInvoiceId).toBeNull();
      return proposals.warnings.map((w) => w.code);
    };
    expect(await warningsOf(f.supplier.name, "INV-1")).toEqual(["CREDITED_INVOICE_NOT_APPROVED"]);
    await approve(f.invoice.id);
    expect(await warningsOf(f.supplier.name, "inv-1")).toEqual(["CREDITED_INVOICE_NOT_FOUND"]);
    expect(await warningsOf("Someone Else", "INV-1")).toEqual(["CREDITED_INVOICE_NOT_FOUND"]);
    expect(await warningsOf(f.supplier.name, null)).toEqual(["CREDITED_INVOICE_NOT_FOUND"]);
    await db.insert(invoices).values({
      kind: "CREDIT_NOTE",
      creditedInvoiceId: f.invoice.id,
      supplierId: f.supplier.id,
      currency: "EUR",
      number: "CN-1",
      status: "APPROVED",
    });
    expect(await warningsOf(f.supplier.name, "CN-1")).toEqual(["CREDITED_INVOICE_IS_CREDIT_NOTE"]);
  });
});
