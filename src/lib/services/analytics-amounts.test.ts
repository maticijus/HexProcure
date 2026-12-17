import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { db, pool } from "@/lib/db";
import { invoiceLines, invoices, poLines, purchaseOrders } from "@/lib/db/schema";
import { seedOrg, truncateAll } from "@/lib/testing/seed";
import { createCategory } from "@/lib/services/master-data/categories";
import { analyticsSummary, spendByGroup, toSafeMinor, type AnalyticsGroupBy } from "./analytics";

beforeEach(async () => {
  await truncateAll();
});

afterAll(async () => {
  await pool.end();
});

type Line = { quantity: number; unitPriceMinor: number; amountMinor?: number };

async function invoiceWith(lines: Line[], categoryId: string | null = null) {
  const s = await seedOrg();
  const [po] = await db.insert(purchaseOrders).values({ supplierId: s.supplier.id, costCenterId: s.cc.id }).returning();
  const [inv] = await db
    .insert(invoices)
    .values({ supplierId: s.supplier.id, purchaseOrderId: po.id, currency: "EUR", number: `N-${crypto.randomUUID()}`, status: "APPROVED" })
    .returning();
  for (const l of lines) {
    const [pl] = await db
      .insert(poLines)
      .values({ purchaseOrderId: po.id, description: "x", kind: l.amountMinor === undefined ? "GOODS" : "SERVICE", quantityOrdered: 1, unitPriceMinor: 0, categoryId })
      .returning();
    await db.insert(invoiceLines).values({
      invoiceId: inv.id,
      poLineId: pl.id,
      quantity: l.quantity,
      unitPriceMinor: l.unitPriceMinor,
      amountMinor: l.amountMinor ?? null,
    });
  }
}

const GROUPS: AnalyticsGroupBy[] = ["supplier", "costCenter", "month", "category"];

describe("spend amounts", () => {
  it("counts a SERVICE line by amount_minor in every grouping and the summary", async () => {
    const cat = await createCategory({ name: "Services", code: null, parentId: null, ownerUserId: null }, (await seedOrg()).finance.id);
    await invoiceWith([{ quantity: 1, unitPriceMinor: 0, amountMinor: 50_000 }], cat.id);
    for (const groupBy of GROUPS) {
      const rows = await spendByGroup({ groupBy });
      expect(rows.map((r) => r.totalMinor), groupBy).toEqual([50_000]);
    }
    expect((await analyticsSummary()).totals[0].totalMinor).toBe(50_000);
  });

  it("does not overflow past the 32-bit range", async () => {
    await invoiceWith([
      { quantity: 1, unitPriceMinor: 2_000_000_000 },
      { quantity: 1, unitPriceMinor: 2_000_000_000 },
      { quantity: 3, unitPriceMinor: 1_000_000_000 },
    ]);
    for (const groupBy of GROUPS) {
      expect((await spendByGroup({ groupBy }))[0].totalMinor, groupBy).toBe(7_000_000_000);
    }
    expect((await analyticsSummary()).totals[0].totalMinor).toBe(7_000_000_000);
  });

  it("mixes goods and service lines", async () => {
    await invoiceWith([{ quantity: 2, unitPriceMinor: 300 }, { quantity: 1, unitPriceMinor: 0, amountMinor: 1_000 }]);
    expect((await spendByGroup({ groupBy: "supplier" }))[0].totalMinor).toBe(1_600);
  });
});

describe("toSafeMinor", () => {
  it("converts bigint strings and rejects values beyond the safe range", () => {
    expect(toSafeMinor("7000000000")).toBe(7_000_000_000);
    expect(toSafeMinor(5)).toBe(5);
    expect(() => toSafeMinor("9007199254740993")).toThrow(/too large/);
  });
});
