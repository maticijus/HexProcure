import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db, pool } from "@/lib/db";

import { invoiceLines, invoices, supplierBankDetails, users } from "@/lib/db/schema";
import { seedOrg, truncateAll } from "@/lib/testing/seed";
import { testIban } from "@/lib/testing/iban";
import { addDaysIso } from "@/domain/dates";
import { todayIso } from "@/lib/timezone";
import { agingReport } from "./payables";
import { getInvoice } from "./reads";
import { listExportableInvoices } from "./payment-files";
import { recordInvoicePayment, revertInvoicePayment } from "@/lib/services/p2p";
import { runWithToken } from "@/lib/services/actor-context";

beforeEach(truncateAll);
afterAll(() => pool.end());

let seq = 0;
async function setup() {
  const o = await seedOrg();
  const [admin] = await db.insert(users).values({ name: "Ada", email: `ada-${crypto.randomUUID()}@hex.test`, role: "ADMIN" }).returning();
  await db.insert(supplierBankDetails).values({ supplierId: o.supplier.id, iban: testIban("DE", "000000000000000001"), changedByUserId: o.finance.id, confirmedByUserId: admin.id, confirmedAt: new Date() });
  return o;
}

/** Net 100.00 at 19 percent, with an approved credit note of net 20.00 at 19 percent. */
async function taxedInvoice(o: Awaited<ReturnType<typeof setup>>, tax: { stated: number | null; rate: number | null }) {
  const [inv] = await db
    .insert(invoices)
    .values({ supplierId: o.supplier.id, currency: "EUR", number: `OA-${++seq}`, status: "APPROVED", statedTaxMinor: tax.stated, dueDate: addDaysIso(todayIso(), -5) })
    .returning();
  await db.insert(invoiceLines).values({ invoiceId: inv.id, quantity: 1, unitPriceMinor: 10_000, taxRateBps: tax.rate });
  const [cn] = await db.insert(invoices).values({ supplierId: o.supplier.id, currency: "EUR", number: `${inv.number}-CN`, kind: "CREDIT_NOTE", creditedInvoiceId: inv.id, status: "APPROVED", statedTaxMinor: tax.stated === null ? null : 380 }).returning();
  await db.insert(invoiceLines).values({ invoiceId: cn.id, quantity: 1, unitPriceMinor: 2_000, taxRateBps: tax.rate });
  return inv;
}

describe("the three open fields of an invoice", () => {
  it("openMinor keeps its value and equals openNetMinor", async () => {
    const o = await setup();
    const inv = await taxedInvoice(o, { stated: 1_900, rate: 1_900 });
    const read = await getInvoice(inv.id);
    expect(read.openMinor).toBe(8_000);
    expect(read.openNetMinor).toBe(read.openMinor);
    expect(read.creditedMinor).toBe(2_000);
  });

  it("openGrossMinor equals the amount of the aging report and of the export list", async () => {
    const o = await setup();
    const inv = await taxedInvoice(o, { stated: 1_900, rate: 1_900 });
    const read = await getInvoice(inv.id);
    expect(read.openTaxKnown).toBe(true);
    expect(read.openGrossMinor).toBe(9_520);
    const aging = await agingReport();
    expect(aging.currencies[0].total.totalMinor).toBe(read.openGrossMinor);
    const listed = (await listExportableInvoices(o.finance.id)).find((i) => i.id === inv.id)!;
    expect(listed.openMinor).toBe(read.openGrossMinor);
  });

  it("openGrossMinor is null when the tax is unknown", async () => {
    const o = await setup();
    const inv = await taxedInvoice(o, { stated: null, rate: null });
    const read = await getInvoice(inv.id);
    expect(read.openTaxKnown).toBe(false);
    expect(read.openGrossMinor).toBeNull();
    expect(read.openMinor).toBe(8_000);
  });

  it("a credit note has no open amount", async () => {
    const o = await setup();
    const inv = await taxedInvoice(o, { stated: 0, rate: 0 });
    const [cn] = await db.select().from(invoices).where(eq(invoices.creditedInvoiceId, inv.id));
    const read = await getInvoice(cn.id);
    expect(read.openMinor).toBeNull();
    expect(read.openNetMinor).toBeNull();
    expect(read.openGrossMinor).toBeNull();
  });
});

describe("the open amounts of a paid invoice", () => {
  it("a PAID invoice shows zero open, net and gross", async () => {
    const o = await setup();
    const inv = await taxedInvoice(o, { stated: 1_900, rate: 1_900 });
    await runWithToken(null, () => recordInvoicePayment(inv.id, todayIso(), o.finance.id));
    const read = await getInvoice(inv.id);
    expect(read.openMinor).toBe(0);
    expect(read.openNetMinor).toBe(0);
    expect(read.openGrossMinor).toBe(0);
    expect(read.openTaxKnown).toBe(true);
  });

  it("a PAID invoice with a credit note and unknown tax shows zero gross, not null", async () => {
    const o = await setup();
    const inv = await taxedInvoice(o, { stated: null, rate: null });
    await db.update(invoices).set({ paymentStatus: "PAID", paidOn: todayIso() }).where(eq(invoices.id, inv.id));
    const read = await getInvoice(inv.id);
    expect(read.creditedMinor).toBe(2_000);
    expect(read.openTaxKnown).toBe(false);
    expect(read.openGrossMinor).toBe(0);
  });

  it("a SCHEDULED invoice still shows its open amount", async () => {
    const o = await setup();
    const inv = await taxedInvoice(o, { stated: 1_900, rate: 1_900 });
    await db.update(invoices).set({ paymentStatus: "SCHEDULED" }).where(eq(invoices.id, inv.id));
    const read = await getInvoice(inv.id);
    expect(read.openMinor).toBe(8_000);
    expect(read.openNetMinor).toBe(8_000);
    expect(read.openGrossMinor).toBe(9_520);
  });

  it("undoing the payment brings the open amount back", async () => {
    const o = await setup();
    const inv = await taxedInvoice(o, { stated: 1_900, rate: 1_900 });
    await runWithToken(null, async () => {
      await recordInvoicePayment(inv.id, todayIso(), o.finance.id);
      await revertInvoicePayment(inv.id, o.finance.id);
    });
    const read = await getInvoice(inv.id);
    expect(read.openMinor).toBe(8_000);
    expect(read.openGrossMinor).toBe(9_520);
  });
});
