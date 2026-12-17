import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { sql } from "drizzle-orm";
import { db, pool } from "@/lib/db";
import { invoiceLines, invoices, poLines, purchaseOrders } from "@/lib/db/schema";
import { seedOrg, truncateAll } from "@/lib/testing/seed";
import { apiRequest, sessionCookie } from "@/lib/testing/api";
import { archiveCategory, createCategory } from "@/lib/services/master-data/categories";
import { GET as spendRoute } from "@/app/api/v1/analytics/spend/route";
import { spendByGroup } from "./analytics";

beforeEach(async () => {
  await truncateAll();
});

afterAll(async () => {
  await pool.end();
});

type Org = Awaited<ReturnType<typeof seedOrg>>;

async function setup() {
  const s = await seedOrg();
  const mk = (name: string, parentId: string | null = null) =>
    createCategory({ name, code: null, parentId, ownerUserId: null }, s.finance.id);
  const it = await mk("IT");
  const hw = await mk("Hardware", it.id);
  const sw = await mk("Software", it.id);
  const fac = await mk("Facilities");
  return { s, it, hw, sw, fac };
}

/** One approved invoice whose lines each bill one PO line of the given category. */
async function approvedInvoice(
  s: Org,
  lines: { categoryId: string | null; amountMinor: number; unlinked?: boolean }[],
  currency = "EUR",
) {
  const [po] = await db
    .insert(purchaseOrders)
    .values({ supplierId: s.supplier.id, costCenterId: s.cc.id, currency })
    .returning();
  const [inv] = await db
    .insert(invoices)
    .values({ supplierId: s.supplier.id, purchaseOrderId: po.id, currency, number: `N-${crypto.randomUUID()}`, status: "APPROVED" })
    .returning();
  for (const l of lines) {
    const [pl] = await db
      .insert(poLines)
      .values({ purchaseOrderId: po.id, description: "x", quantityOrdered: 1, unitPriceMinor: l.amountMinor, categoryId: l.categoryId })
      .returning();
    await db.insert(invoiceLines).values({
      invoiceId: inv.id,
      poLineId: l.unlinked ? null : pl.id,
      quantity: 1,
      unitPriceMinor: l.amountMinor,
    });
  }
  return inv;
}

describe("spendByGroup category", () => {
  it("rolls children into the top level and counts a shared invoice once", async () => {
    const { s, it, hw, sw, fac } = await setup();
    await approvedInvoice(s, [{ categoryId: hw.id, amountMinor: 700 }, { categoryId: sw.id, amountMinor: 300 }]);
    await approvedInvoice(s, [{ categoryId: it.id, amountMinor: 100 }, { categoryId: fac.id, amountMinor: 50 }]);
    const rows = await spendByGroup({ groupBy: "category" });
    expect(rows).toEqual([
      { key: "IT", categoryId: it.id, parentId: null, currency: "EUR", totalMinor: 1100, documentCount: 2 },
      { key: "Facilities", categoryId: fac.id, parentId: null, currency: "EUR", totalMinor: 50, documentCount: 1 },
    ]);
  });

  it("level=leaf keeps subcategories apart under a path key", async () => {
    const { s, it, hw, sw } = await setup();
    await approvedInvoice(s, [{ categoryId: hw.id, amountMinor: 700 }, { categoryId: sw.id, amountMinor: 300 }, { categoryId: it.id, amountMinor: 10 }]);
    const rows = await spendByGroup({ groupBy: "category", level: "leaf" });
    expect(rows.map((r) => [r.key, r.totalMinor, r.documentCount, r.parentId])).toEqual([
      ["IT / Hardware", 700, 1, it.id],
      ["IT / Software", 300, 1, it.id],
      ["IT", 10, 1, null],
    ]);
  });

  it("puts lines without a category or without a PO line into Uncategorised", async () => {
    const { s, hw } = await setup();
    await approvedInvoice(s, [{ categoryId: null, amountMinor: 40 }]);
    await approvedInvoice(s, [{ categoryId: hw.id, amountMinor: 60, unlinked: true }]);
    const rows = await spendByGroup({ groupBy: "category" });
    expect(rows).toEqual([
      { key: "Uncategorised", categoryId: null, parentId: null, currency: "EUR", totalMinor: 100, documentCount: 2 },
    ]);
  });

  it("keeps archived categories in the report and splits by currency", async () => {
    const { s, fac } = await setup();
    await approvedInvoice(s, [{ categoryId: fac.id, amountMinor: 500 }]);
    await approvedInvoice(s, [{ categoryId: fac.id, amountMinor: 70 }], "USD");
    await archiveCategory(fac.id, s.finance.id);
    const rows = await spendByGroup({ groupBy: "category" });
    expect(rows.map((r) => [r.key, r.currency, r.totalMinor])).toEqual([
      ["Facilities", "EUR", 500],
      ["Facilities", "USD", 70],
    ]);
  });

  it("ignores unapproved invoices and honours the date range", async () => {
    const { s, fac } = await setup();
    const inv = await approvedInvoice(s, [{ categoryId: fac.id, amountMinor: 500 }]);
    await db.execute(sql`UPDATE invoices SET created_at = '2020-01-05' WHERE id = ${inv.id}`);
    await approvedInvoice(s, [{ categoryId: fac.id, amountMinor: 9 }]);
    await db.execute(sql`UPDATE invoices SET status = 'PENDING' WHERE id <> ${inv.id}`);
    expect((await spendByGroup({ groupBy: "category", from: "2020-01-01", to: "2020-01-31" }))[0].totalMinor).toBe(500);
    expect(await spendByGroup({ groupBy: "category", from: "2021-01-01" })).toEqual([]);
  });

  it("totals per currency match the supplier grouping", async () => {
    const { s, hw, fac } = await setup();
    await approvedInvoice(s, [{ categoryId: hw.id, amountMinor: 700 }, { categoryId: null, amountMinor: 5 }]);
    await approvedInvoice(s, [{ categoryId: fac.id, amountMinor: 50 }]);
    const sum = (rows: { currency: string; totalMinor: number }[]) => rows.reduce((n, r) => n + r.totalMinor, 0);
    expect(sum(await spendByGroup({ groupBy: "category" }))).toBe(755);
    expect(sum(await spendByGroup({ groupBy: "supplier" }))).toBe(755);
    expect(sum(await spendByGroup({ groupBy: "category", level: "leaf" }))).toBe(755);
  });
});

describe("GET /analytics/spend?groupBy=category", () => {
  it("serves category rows to FINANCE and rejects other roles and a bad level", async () => {
    const { s, fac } = await setup();
    await approvedInvoice(s, [{ categoryId: fac.id, amountMinor: 50 }]);
    const url = (q: string) => `http://x/api/v1/analytics/spend?${q}`;
    const finance = await sessionCookie("FINANCE");
    const res = await spendRoute(apiRequest(finance, "GET", undefined, url("groupBy=category")));
    expect(res.status).toBe(200);
    expect((await res.json()).rows).toEqual([
      { key: "Facilities", categoryId: fac.id, parentId: null, currency: "EUR", totalMinor: 50, documentCount: 1 },
    ]);
    const leaf = await spendRoute(apiRequest(finance, "GET", undefined, url("groupBy=category&level=leaf")));
    expect(leaf.status).toBe(200);
    const bad = await spendRoute(apiRequest(finance, "GET", undefined, url("groupBy=category&level=mid")));
    expect(bad.status).toBe(400);
    for (const role of ["REQUESTER", "MANAGER"] as const) {
      const cookie = await sessionCookie(role);
      expect((await spendRoute(apiRequest(cookie, "GET", undefined, url("groupBy=category")))).status).toBe(403);
    }
  });
});
