import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { eq } from "drizzle-orm";
import { db, pool } from "@/lib/db";
import { approvals, integrationEvents, invoiceLines, invoices, poLines, users } from "@/lib/db/schema";
import { MAX_MINOR_AMOUNT } from "@/domain/money";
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
import { getInvoice, listInvoices, parseListQuery } from "@/lib/services/reads";

beforeEach(truncateAll);
afterAll(() => pool.end());

/** One PO with a 10 x 1999 goods line, received in full. */
async function receivedPo() {
  const s = await seedOrg();
  const req = await createRequisitionWithLine(s.requester.id, s.supplier.id, s.cc.id, 10, 1999);
  await submitRequisition(req.id, s.requester.id);
  for (const a of await db.select().from(approvals)) {
    await decideApproval(a.id, a.approverRole === "FINANCE" ? s.finance.id : s.manager.id, "approve");
  }
  const po = await createPurchaseOrder(req.id, s.manager.id);
  const [poLine] = await db.select().from(poLines).where(eq(poLines.purchaseOrderId, po.purchaseOrderId));
  await addReceipt(po.purchaseOrderId, [{ poLineId: poLine.id, quantityReceived: 10 }], s.requester.id);
  return { s, poId: po.purchaseOrderId, poLine };
}

const listAll = () => listInvoices(parseListQuery("http://x/i", "invoice"));


/** The person who enters a document cannot approve it, so the approver is a second FINANCE user. */
async function financeTwo() {
  const [row] = await db
    .insert(users)
    .values({ name: "Finn Finance", email: `finn-${crypto.randomUUID()}@hex.test`, role: "FINANCE" })
    .returning();
  return row;
}

describe("createInvoice with tax", () => {
  it("stores the rate per line and the stated tax total", async () => {
    const { s, poId, poLine } = await receivedPo();
    const inv = await createInvoice(
      {
        supplierId: s.supplier.id,
        purchaseOrderId: poId,
        number: "T-1",
        statedTaxMinor: 3798,
        lines: [{ poLineId: poLine.id, quantity: 10, unitPriceMinor: 1999, taxRateBps: 1900 }],
      },
      s.finance.id,
    );
    const [line] = await db.select().from(invoiceLines).where(eq(invoiceLines.invoiceId, inv.id));
    expect(line.taxRateBps).toBe(1900);
    const [row] = await db.select().from(invoices).where(eq(invoices.id, inv.id));
    expect(row.statedTaxMinor).toBe(3798);
  });

  it("stores null, not 0, when no rate and no stated tax are given", async () => {
    const { s, poId, poLine } = await receivedPo();
    const inv = await createInvoice(
      { supplierId: s.supplier.id, purchaseOrderId: poId, number: "T-2", lines: [{ poLineId: poLine.id, quantity: 10, unitPriceMinor: 1999 }] },
      s.finance.id,
    );
    const [line] = await db.select().from(invoiceLines).where(eq(invoiceLines.invoiceId, inv.id));
    expect(line.taxRateBps).toBeNull();
    const [row] = await db.select().from(invoices).where(eq(invoices.id, inv.id));
    expect(row.statedTaxMinor).toBeNull();
  });

  it("treats an explicit null like an omitted rate or stated tax", async () => {
    const { s, poId, poLine } = await receivedPo();
    const inv = await createInvoice(
      {
        supplierId: s.supplier.id,
        purchaseOrderId: poId,
        number: "T-3",
        statedTaxMinor: null,
        lines: [{ poLineId: poLine.id, quantity: 10, unitPriceMinor: 1999, taxRateBps: null }],
      },
      s.finance.id,
    );
    const [line] = await db.select().from(invoiceLines).where(eq(invoiceLines.invoiceId, inv.id));
    expect(line.taxRateBps).toBeNull();
  });

  it.each([
    ["a rate above 10000", { taxRateBps: 10001 }, {}],
    ["a negative rate", { taxRateBps: -1 }, {}],
    ["a fractional rate", { taxRateBps: 19.5 }, {}],
    ["a rate that is text", { taxRateBps: "19" as unknown as number }, {}],
    ["a negative stated tax", {}, { statedTaxMinor: -1 }],
    ["a fractional stated tax", {}, { statedTaxMinor: 1.5 }],
    ["a stated tax above the integer limit", {}, { statedTaxMinor: MAX_MINOR_AMOUNT + 1 }],
    ["a stated tax that is text", {}, { statedTaxMinor: "5" as unknown as number }],
  ])("rejects %s with VALIDATION and writes nothing", async (_name, linePatch, headerPatch) => {
    const { s, poId, poLine } = await receivedPo();
    await expect(
      createInvoice(
        {
          supplierId: s.supplier.id,
          purchaseOrderId: poId,
          number: "T-BAD",
          lines: [{ poLineId: poLine.id, quantity: 10, unitPriceMinor: 1999, ...linePatch }],
          ...headerPatch,
        },
        s.finance.id,
      ),
    ).rejects.toMatchObject({ code: "VALIDATION" });
    expect(await db.select().from(invoices)).toHaveLength(0);
  });

  it("rejects a line whose net times rate leaves the safe integer range", async () => {
    const { s, poId, poLine } = await receivedPo();
    await expect(
      createInvoice(
        {
          supplierId: s.supplier.id,
          purchaseOrderId: poId,
          number: "T-BIG",
          lines: [{ poLineId: poLine.id, quantity: MAX_MINOR_AMOUNT, unitPriceMinor: MAX_MINOR_AMOUNT, taxRateBps: 1900 }],
        },
        s.finance.id,
      ),
    ).rejects.toMatchObject({ code: "VALIDATION" });
  });
});

describe("matching and approval with tax", () => {
  async function invoiceWith(rate: number | null, number: string, unitPriceMinor = 1999) {
    const { s, poId, poLine } = await receivedPo();
    const inv = await createInvoice(
      { supplierId: s.supplier.id, purchaseOrderId: poId, number, lines: [{ poLineId: poLine.id, quantity: 10, unitPriceMinor, taxRateBps: rate }] },
      s.finance.id,
    );
    return { s, inv, poLine };
  }

  async function approvedPayload(rate: number | null) {
    const { s, inv } = await invoiceWith(rate, "A-1");
    await matchInvoiceById(inv.id, s.finance.id);
    await approveInvoice(inv.id, (await financeTwo()).id);
    const events = await db.select().from(integrationEvents).where(eq(integrationEvents.eventType, "INVOICE_APPROVED"));
    expect(events).toHaveLength(1);
    return events[0].payload as Record<string, unknown>;
  }

  it("INVOICE_APPROVED carries null tax and gross, not 0, when a rate is unknown", async () => {
    const payload = await approvedPayload(null);
    expect(payload.totalMinor).toBe(19990);
    expect(payload).toHaveProperty("taxMinor", null);
    expect(payload).toHaveProperty("grossMinor", null);
  });

  it("gross stays net plus tax when a GOODS line carries an amount that billing ignores", async () => {
    const { s, poId, poLine } = await receivedPo();
    const inv = await createInvoice(
      {
        supplierId: s.supplier.id,
        purchaseOrderId: poId,
        number: "G-1",
        lines: [{ poLineId: poLine.id, quantity: 10, unitPriceMinor: 1999, amountMinor: 5, taxRateBps: 1000 }],
      },
      s.finance.id,
    );
    await matchInvoiceById(inv.id, s.finance.id);
    await approveInvoice(inv.id, (await financeTwo()).id);
    const [event] = await db.select().from(integrationEvents).where(eq(integrationEvents.eventType, "INVOICE_APPROVED"));
    const p = event.payload as { totalMinor: number; taxMinor: number; grossMinor: number };
    expect(p.totalMinor).toBe(19990);
    expect(p.taxMinor).toBe(1999);
    expect(p.grossMinor).toBe(p.totalMinor + p.taxMinor);
  });
});

describe("invoice reads with tax", () => {
  it("detail returns per-line rate and tax and the invoice totals", async () => {
    const { s, poId, poLine } = await receivedPo();
    const inv = await createInvoice(
      {
        supplierId: s.supplier.id,
        purchaseOrderId: poId,
        number: "R-1",
        statedTaxMinor: 3800,
        lines: [{ poLineId: poLine.id, quantity: 10, unitPriceMinor: 1999, taxRateBps: 1900 }],
      },
      s.finance.id,
    );
    const d = await getInvoice(inv.id);
    expect(d).toMatchObject({
      totalMinor: 19990,
      taxMinor: 3798,
      grossMinor: 23788,
      statedTaxMinor: 3800,
      taxDifferenceMinor: 2,
    });
    expect(d.lines[0]).toMatchObject({ taxRateBps: 1900, lineTaxMinor: 3798, lineTotalMinor: 19990 });
  });

  it("detail and list return null tax figures for an invoice without rates", async () => {
    const { s, poId, poLine } = await receivedPo();
    const inv = await createInvoice(
      { supplierId: s.supplier.id, purchaseOrderId: poId, number: "R-2", statedTaxMinor: 100, lines: [{ poLineId: poLine.id, quantity: 10, unitPriceMinor: 1999 }] },
      s.finance.id,
    );
    const d = await getInvoice(inv.id);
    expect(d).toMatchObject({ totalMinor: 19990, taxMinor: null, grossMinor: null, statedTaxMinor: 100, taxDifferenceMinor: null });
    expect(d.lines[0]).toMatchObject({ taxRateBps: null, lineTaxMinor: null });
    const [row] = await listAll();
    expect(row).toMatchObject({ totalMinor: 19990, taxMinor: null, grossMinor: null, statedTaxMinor: 100, taxDifferenceMinor: null });
  });

  it("list sums tax per line for several invoices without mixing them up", async () => {
    const { s, poId, poLine } = await receivedPo();
    const mk = (number: string, bps: number | null) =>
      createInvoice(
        { supplierId: s.supplier.id, purchaseOrderId: poId, number, lines: [{ poLineId: poLine.id, quantity: 1, unitPriceMinor: 10000, taxRateBps: bps }] },
        s.finance.id,
      );
    await mk("L-1", 2100);
    await mk("L-2", 700);
    await mk("L-3", null);
    const rows = await listAll();
    const by = Object.fromEntries(rows.map((r) => [r.number, r]));
    expect(by["L-1"]).toMatchObject({ totalMinor: 10000, taxMinor: 2100, grossMinor: 12100 });
    expect(by["L-2"]).toMatchObject({ totalMinor: 10000, taxMinor: 700, grossMinor: 10700 });
    expect(by["L-3"]).toMatchObject({ totalMinor: 10000, taxMinor: null, grossMinor: null });
  });

  it("an invoice row inserted without the new columns reads back with a null rate", async () => {
    const { s, poId, poLine } = await receivedPo();
    const [inv] = await db.insert(invoices).values({ supplierId: s.supplier.id, purchaseOrderId: poId, currency: "EUR", number: "O-1" }).returning();
    await db.insert(invoiceLines).values({ invoiceId: inv.id, poLineId: poLine.id, quantity: 1, unitPriceMinor: 700 });
    const d = await getInvoice(inv.id);
    expect(d.lines[0].taxRateBps).toBeNull();
    expect(d.taxMinor).toBeNull();
  });
});

describe("large line amounts", () => {
  it("lists an invoice whose goods line quantity times unit price exceeds the int4 range", async () => {
    const { s, poId, poLine } = await receivedPo();
    await createInvoice(
      { supplierId: s.supplier.id, purchaseOrderId: poId, number: "BIG-1", lines: [{ poLineId: poLine.id, quantity: 70_000, unitPriceMinor: 40_000 }] },
      s.finance.id,
    );
    const [row] = await listAll();
    expect(row.totalMinor).toBe(2_800_000_000);
  });

  it("refuses a line whose quantity times unit price is not a safe integer, with or without a rate", async () => {
    const { s, poId, poLine } = await receivedPo();
    for (const [n, taxRateBps] of [["BIG-2", undefined], ["BIG-3", 1900]] as const) {
      await expect(
        createInvoice(
          { supplierId: s.supplier.id, purchaseOrderId: poId, number: n, lines: [{ poLineId: poLine.id, quantity: MAX_MINOR_AMOUNT, unitPriceMinor: MAX_MINOR_AMOUNT, taxRateBps }] },
          s.finance.id,
        ),
      ).rejects.toMatchObject({ code: "VALIDATION" });
    }
    expect(await db.select().from(invoices)).toHaveLength(0);
  });
});

