import { beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { costCenters, invoiceLines, invoices, poLines, purchaseOrders, receiptLines, receipts, suppliers } from "@/lib/db/schema";
import { truncateAll } from "@/lib/testing/seed";
import { accrualsReport } from "./accruals";

beforeEach(async () => {
  await truncateAll();
});

async function fixture() {
  const [acme] = await db.insert(suppliers).values({ name: "Acme" }).returning();
  const [cc] = await db.insert(costCenters).values({ name: "IT" }).returning();
  const mkPo = async (status: "OPEN" | "CLOSED" | "CANCELLED", currency = "EUR") =>
    (await db.insert(purchaseOrders).values({ supplierId: acme.id, costCenterId: cc.id, status, currency }).returning())[0];
  const mkLine = async (poId: string, qty: number, price: number, kind: "GOODS" | "SERVICE" = "GOODS") =>
    (await db.insert(poLines).values({ purchaseOrderId: poId, description: "x", quantityOrdered: qty, unitPriceMinor: price, kind }).returning())[0];
  const receive = async (poId: string, poLineId: string, qty: number, at?: string) => {
    const [r] = await db.insert(receipts).values({ purchaseOrderId: poId, ...(at ? { receivedAt: new Date(at) } : {}) }).returning();
    await db.insert(receiptLines).values({ receiptId: r.id, poLineId, quantityReceived: qty });
  };
  const invoice = async (
    poId: string, poLineId: string, qty: number, price: number,
    status: "PENDING" | "MATCHED" | "EXCEPTION" | "APPROVED", at?: string, amountMinor?: number,
  ) => {
    const [i] = await db.insert(invoices).values({
      supplierId: acme.id, purchaseOrderId: poId, currency: "EUR", number: `N-${Math.random()}`, status, ...(at ? { createdAt: new Date(at) } : {}),
    }).returning();
    await db.insert(invoiceLines).values({ invoiceId: i.id, poLineId, quantity: qty, unitPriceMinor: price, amountMinor });
  };
  return { acme, cc, mkPo, mkLine, receive, invoice };
}

describe("accrualsReport", () => {
  it("counts only MATCHED and APPROVED invoices and skips cancelled orders", async () => {
    const f = await fixture();
    const po = await f.mkPo("OPEN");
    const line = await f.mkLine(po.id, 10, 1_000);
    await f.receive(po.id, line.id, 6);
    await f.invoice(po.id, line.id, 1, 1_000, "MATCHED");
    await f.invoice(po.id, line.id, 1, 1_000, "APPROVED");
    await f.invoice(po.id, line.id, 3, 1_000, "PENDING");
    await f.invoice(po.id, line.id, 3, 1_000, "EXCEPTION");
    const cancelled = await f.mkPo("CANCELLED");
    const cl = await f.mkLine(cancelled.id, 5, 1_000);
    await f.receive(cancelled.id, cl.id, 5);

    const out = await accrualsReport({ groupBy: "supplier" });
    expect(out.totals).toEqual([{ currency: "EUR", receivedNotInvoicedMinor: 4_000, openCommitmentMinor: 4_000 }]);
    expect(out.rows).toEqual([{ key: "Acme", currency: "EUR", receivedNotInvoicedMinor: 4_000, openCommitmentMinor: 4_000 }]);
  });

  it("groups by cost center and keeps currencies apart", async () => {
    const f = await fixture();
    const eur = await f.mkPo("OPEN");
    await f.mkLine(eur.id, 1, 500);
    const usd = await f.mkPo("OPEN", "USD");
    await f.mkLine(usd.id, 2, 500);
    const out = await accrualsReport({ groupBy: "costCenter" });
    expect(out.rows.map((r) => [r.key, r.currency, r.openCommitmentMinor])).toEqual([
      ["IT", "EUR", 500],
      ["IT", "USD", 1_000],
    ]);
  });

  it("service lines use accepted and invoiced amounts", async () => {
    const f = await fixture();
    const po = await f.mkPo("OPEN");
    const line = await f.mkLine(po.id, 1, 50_000, "SERVICE");
    await f.receive(po.id, line.id, 1);
    await f.invoice(po.id, line.id, 1, 0, "MATCHED", undefined, 20_000);
    const out = await accrualsReport({ groupBy: "supplier" });
    expect(out.totals[0]).toMatchObject({ receivedNotInvoicedMinor: 30_000, openCommitmentMinor: 0 });
  });

  it("asOf ignores receipts and invoices created after that day", async () => {
    const f = await fixture();
    const po = await f.mkPo("OPEN");
    const line = await f.mkLine(po.id, 10, 1_000);
    await f.receive(po.id, line.id, 4, "2026-03-10T12:00:00Z");
    await f.receive(po.id, line.id, 2, "2026-03-20T12:00:00Z");
    await f.invoice(po.id, line.id, 1, 1_000, "APPROVED", "2026-03-25T12:00:00Z");
    await f.invoice(po.id, line.id, 1, 1_000, "APPROVED", "2026-03-12T12:00:00Z");
    await db.execute(sql`UPDATE purchase_orders SET created_at = '2026-03-01T00:00:00Z'`);

    const early = await accrualsReport({ groupBy: "supplier", asOf: "2026-03-15" });
    expect(early.totals[0]).toMatchObject({ receivedNotInvoicedMinor: 3_000, openCommitmentMinor: 6_000 });
    const late = await accrualsReport({ groupBy: "supplier", asOf: "2026-03-31" });
    expect(late.totals[0]).toMatchObject({ receivedNotInvoicedMinor: 4_000, openCommitmentMinor: 4_000 });
    const before = await accrualsReport({ groupBy: "supplier", asOf: "2026-02-01" });
    expect(before.totals).toEqual([]);
  });

  it("rejects a bad asOf and a bad groupBy", async () => {
    await expect(accrualsReport({ groupBy: "supplier", asOf: "2026-02-30" })).rejects.toMatchObject({ code: "VALIDATION" });
    await expect(accrualsReport({ groupBy: "month" as never })).rejects.toMatchObject({ code: "VALIDATION" });
  });
});
