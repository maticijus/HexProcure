import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { db, pool } from "@/lib/db";
import { invoiceLines, invoices, poLines, purchaseOrders, suppliers } from "@/lib/db/schema";
import { seedOrg, truncateAll } from "@/lib/testing/seed";
import { MAX_OPEN_INVOICES, agingReport, loadOpenInvoices } from "./payables";

beforeEach(async () => {
  await truncateAll();
});
afterAll(async () => {
  await pool.end();
});

const TODAY = "2026-12-18";
const daysBack = (days: number) => new Date(Date.UTC(2026, 11, 18 - days)).toISOString().slice(0, 10);

async function supplier(name = "Acme") {
  const [s] = await db.insert(suppliers).values({ name }).returning();
  return s;
}

async function invoice(
  supplierId: string,
  o: {
    number: string;
    status?: "PENDING" | "MATCHED" | "APPROVED";
    paid?: boolean;
    dueDate?: string | null;
    net?: number;
    statedTax?: number | null;
    credits?: { number: string; net: number; status?: "PENDING" | "APPROVED" }[];
  },
) {
  const [inv] = await db
    .insert(invoices)
    .values({
      supplierId,
      currency: "EUR",
      number: o.number,
      status: o.status ?? "APPROVED",
      dueDate: o.dueDate === undefined ? daysBack(45) : o.dueDate,
      statedTaxMinor: o.statedTax ?? null,
      paymentStatus: o.paid ? "PAID" : "UNPAID",
      paidOn: o.paid ? TODAY : null,
    })
    .returning();
  await db.insert(invoiceLines).values({ invoiceId: inv.id, quantity: 1, unitPriceMinor: o.net ?? 10_000 });
  for (const c of o.credits ?? []) {
    const [cn] = await db
      .insert(invoices)
      .values({ supplierId, currency: "EUR", number: c.number, kind: "CREDIT_NOTE", creditedInvoiceId: inv.id, status: c.status ?? "APPROVED" })
      .returning();
    await db.insert(invoiceLines).values({ invoiceId: cn.id, quantity: 1, unitPriceMinor: c.net });
  }
  return inv;
}

describe("loadOpenInvoices", () => {
  it("an approved credit note lowers the open amount of its invoice", async () => {
    const s = await supplier();
    await invoice(s.id, { number: "A-1", credits: [{ number: "A-1-CN", net: 2_500 }] });
    const rows = await loadOpenInvoices(db);
    expect(rows).toMatchObject({ truncated: false, items: [{ number: "A-1", openMinor: 7_500, taxKnown: false, supplierName: "Acme" }] });
  });

  it("a credit note that is not approved changes nothing", async () => {
    const s = await supplier();
    await invoice(s.id, { number: "A-1", credits: [{ number: "A-1-CN", net: 2_500, status: "PENDING" }] });
    expect((await loadOpenInvoices(db)).items[0].openMinor).toBe(10_000);
  });

  it("a paid invoice is not in the report", async () => {
    const s = await supplier();
    await invoice(s.id, { number: "P-1", paid: true });
    expect((await loadOpenInvoices(db)).items).toEqual([]);
  });

  it("a credit note on a paid invoice is not in the report", async () => {
    const s = await supplier();
    await invoice(s.id, { number: "P-1", paid: true, credits: [{ number: "P-1-CN", net: 1_000 }] });
    const report = await agingReport(TODAY);
    expect(report.currencies).toEqual([]);
  });

  it("a pending or matched invoice is not in the report", async () => {
    const s = await supplier();
    await invoice(s.id, { number: "X-1", status: "PENDING" });
    await invoice(s.id, { number: "X-2", status: "MATCHED" });
    expect((await loadOpenInvoices(db)).items).toEqual([]);
  });

  it("filters by invoice ids", async () => {
    const s = await supplier();
    const a = await invoice(s.id, { number: "F-1" });
    await invoice(s.id, { number: "F-2" });
    expect((await loadOpenInvoices(db, { invoiceIds: [a.id] })).items.map((i) => i.number)).toEqual(["F-1"]);
  });
});

describe("agingReport", () => {
  it("puts an invoice 45 days past due under 31 to 60 and leaves out a fully credited one", async () => {
    const s = await supplier();
    await invoice(s.id, { number: "G-1", statedTax: 0 });
    await invoice(s.id, { number: "G-2", statedTax: 0, credits: [{ number: "G-2-CN", net: 10_000 }] });
    const report = await agingReport(TODAY);
    expect(report.asOf).toBe(TODAY);
    expect(report.currencies).toHaveLength(1);
    expect(report.currencies[0].suppliers[0]).toMatchObject({ d31_60: 10_000, totalMinor: 10_000, taxUnknown: false });
  });
});

describe("loadOpenInvoices net basis", () => {
  it("counts amount_minor on SERVICE lines only, and quantity times price on GOODS lines", async () => {
    const org = await seedOrg();
    const [po] = await db.insert(purchaseOrders).values({ supplierId: org.supplier.id, costCenterId: org.cc.id }).returning();
    const [goods, service] = await db
      .insert(poLines)
      .values([
        { purchaseOrderId: po.id, description: "Goods", quantityOrdered: 2, unitPriceMinor: 1_000, kind: "GOODS" },
        { purchaseOrderId: po.id, description: "Service", quantityOrdered: 1, unitPriceMinor: 1_000, kind: "SERVICE" },
      ])
      .returning();
    const [inv] = await db
      .insert(invoices)
      .values({ supplierId: org.supplier.id, purchaseOrderId: po.id, currency: "EUR", number: "NB-1", status: "APPROVED", dueDate: daysBack(10), statedTaxMinor: 0 })
      .returning();
    await db.insert(invoiceLines).values([
      { invoiceId: inv.id, poLineId: goods.id, quantity: 2, unitPriceMinor: 1_000, amountMinor: 9_999 },
      { invoiceId: inv.id, poLineId: service.id, quantity: 1, unitPriceMinor: 1_000, amountMinor: 7_000 },
    ]);
    expect((await loadOpenInvoices(db)).items[0].openMinor).toBe(2_000 + 7_000);
  });
});

describe("loadOpenInvoices cap and order", () => {
  it("orders by oldest due date first with no due date last", async () => {
    const s = await supplier();
    await invoice(s.id, { number: "O-null", dueDate: null });
    await invoice(s.id, { number: "O-10", dueDate: daysBack(10) });
    await invoice(s.id, { number: "O-30", dueDate: daysBack(30) });
    const { items, truncated } = await loadOpenInvoices(db);
    expect(items.map((i) => i.number)).toEqual(["O-30", "O-10", "O-null"]);
    expect(truncated).toBe(false);
  });

  it("stops at the cap, keeps the oldest due dates and reports truncated", async () => {
    const s = await supplier();
    await invoice(s.id, { number: "C-null", dueDate: null });
    await invoice(s.id, { number: "C-10", dueDate: daysBack(10) });
    await invoice(s.id, { number: "C-30", dueDate: daysBack(30) });
    const capped = await loadOpenInvoices(db, { limit: 2 });
    expect(capped.truncated).toBe(true);
    expect(capped.items.map((i) => i.number)).toEqual(["C-30", "C-10"]);
    const exact = await loadOpenInvoices(db, { limit: 3 });
    expect(exact.truncated).toBe(false);
    expect(exact.items).toHaveLength(3);
  });

  it("the default cap is 5,000", () => {
    expect(MAX_OPEN_INVOICES).toBe(5_000);
  });
});
