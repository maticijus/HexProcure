import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { eq, sql } from "drizzle-orm";
import { db, pool } from "@/lib/db";
import {
  users,
  suppliers,
  costCenters,
  budgets,
  approvalRules,
  requisitions,
  requisitionLines,
  approvals,
  purchaseOrders,
  poLines,
  invoices,
  invoiceLines,
} from "@/lib/db/schema";
import { truncateAll } from "@/lib/testing/seed";
import { errorToResponse } from "@/lib/api/helpers";
import { spendByGroup, analyticsSummary, monthlyBudgetOverview } from "./analytics";

beforeEach(async () => {
  await truncateAll();
});

const FINANCE_MONTHS_AGO = (n: number) => {
  const d = new Date();
  d.setMonth(d.getMonth() - n);
  return d;
};

async function approvedInvoice(opts: {
  supplierName: string;
  ccName: string;
  amountMinor: number;
  monthsAgo?: number;
  currency?: string;
}) {
  const [requester] = await db.insert(users).values({
    name: "R", email: `r-${Math.random()}@hex.test`,
  }).returning();
  const supplier =
    (await db.select().from(suppliers).where(eq(suppliers.name, opts.supplierName)))[0] ??
    (await db.insert(suppliers).values({ name: opts.supplierName }).returning())[0];
  const cc =
    (await db.select().from(costCenters).where(eq(costCenters.name, opts.ccName)))[0] ??
    (await db.insert(costCenters).values({ name: opts.ccName }).returning())[0];
  await db
    .insert(budgets)
    .values({ costCenterId: cc.id, yearMonth: new Date().toISOString().slice(0, 7), budgetedMinor: 10_000_000 })
    .onConflictDoNothing();
  await db.insert(approvalRules).values({
    sequence: 1, minMinor: 0, maxMinor: null, approverRole: "MANAGER", currency: "EUR",
  });

  const [req] = await db.insert(requisitions).values({
    requesterId: requester.id, supplierId: supplier.id, costCenterId: cc.id,
    currency: opts.currency ?? "EUR",
  }).returning();
  await db.insert(requisitionLines).values({
    requisitionId: req.id, description: "x", quantity: 1,
    unitPriceMinor: opts.amountMinor,
  });
  await db.insert(approvals).values({
    requisitionId: req.id, approverRole: "MANAGER", sequence: 0,
    decision: "APPROVE", decidedAt: new Date(),
  });
  await db.update(requisitions).set({ status: "APPROVED" }).where(sql`id = ${req.id}`);

  const [po] = await db.insert(purchaseOrders).values({
    requisitionId: req.id, supplierId: supplier.id, costCenterId: cc.id,
    currency: opts.currency ?? "EUR",
  }).returning();
  await db.insert(poLines).values({
    purchaseOrderId: po.id, description: "x", quantityOrdered: 1,
    unitPriceMinor: opts.amountMinor,
  });

  const createdAt = FINANCE_MONTHS_AGO(opts.monthsAgo ?? 0);
  const [inv] = await db.insert(invoices).values({
    supplierId: supplier.id, purchaseOrderId: po.id, currency: opts.currency ?? "EUR",
    number: `N-${Math.random()}`, status: "APPROVED", createdAt,
  }).returning();
  await db.update(invoices).set({ createdAt }).where(sql`id = ${inv.id}`);
  await db.insert(invoiceLines).values({
    invoiceId: inv.id, poLineId: (
      await db.execute(sql`SELECT id FROM po_lines LIMIT 1`)
    ).rows[0] ? ((await db.select().from(poLines))[0]?.id ?? null) : null,
    quantity: 1, unitPriceMinor: opts.amountMinor,
  });

  return { supplier: opts.supplierName, cc: opts.ccName, amountMinor: opts.amountMinor };
}

describe("spendByGroup", () => {
  it("aggregates approved-invoice spend by supplier", async () => {
    await approvedInvoice({ supplierName: "Acme", ccName: "IT", amountMinor: 100_000 });
    await approvedInvoice({ supplierName: "Acme", ccName: "IT", amountMinor: 50_000 });
    await approvedInvoice({ supplierName: "Globex", ccName: "IT", amountMinor: 25_000 });

    const rows = await spendByGroup({ groupBy: "supplier" });
    expect(rows.find((r) => r.key === "Acme")).toMatchObject({
      totalMinor: 150_000, documentCount: 2,
    });
    expect(rows.find((r) => r.key === "Globex")).toMatchObject({ totalMinor: 25_000 });
  });

  it("groups by cost center and by month", async () => {
    await approvedInvoice({ supplierName: "A", ccName: "IT", amountMinor: 100_000 });
    await approvedInvoice({ supplierName: "B", ccName: "Facilities", amountMinor: 40_000, monthsAgo: 2 });

    const byCC = await spendByGroup({ groupBy: "costCenter" });
    expect(byCC.map((r) => r.totalMinor).sort((a, b) => b - a)).toEqual([100_000, 40_000]);

    const byMonth = await spendByGroup({ groupBy: "month" });
    expect(byMonth.length).toBeGreaterThanOrEqual(2);
  });

  it("respects from/to filters and excludes non-approved invoices", async () => {
    await approvedInvoice({ supplierName: "A", ccName: "IT", amountMinor: 100_000, monthsAgo: 3 });
    await approvedInvoice({ supplierName: "B", ccName: "IT", amountMinor: 900_000 }); // this month

    const recent = await spendByGroup({
      groupBy: "supplier",
      from: new Date(Date.now() - 30 * 864e5).toISOString().slice(0, 10),
      to: new Date().toISOString().slice(0, 10),
    });
    // only the current-month invoice falls inside the window
    expect(recent.some((r) => r.key === "B" && r.totalMinor === 900_000)).toBe(true);
    expect(recent.some((r) => r.key === "A")).toBe(false);
  });

  it("counts only APPROVED invoices in totals", async () => {
    await approvedInvoice({ supplierName: "A", ccName: "IT", amountMinor: 100_000 });
    // an EXCEPTION invoice must not count
    const [inv] = await db.insert(invoices).values({
      supplierId: (await db.select().from(suppliers))[0].id,
      purchaseOrderId: (await db.select().from(purchaseOrders))[0].id,
      currency: "EUR", number: "X", status: "EXCEPTION",
    }).returning();
    void inv;

    const rows = await spendByGroup({ groupBy: "supplier" });
    expect(rows[0]).toMatchObject({ totalMinor: 100_000, documentCount: 1 });
  });
});

describe("spendByGroup multi-currency", () => {
  it("never sums across currencies: one row per key and currency", async () => {
    await approvedInvoice({ supplierName: "Acme", ccName: "IT", amountMinor: 100_000 });
    await approvedInvoice({ supplierName: "Acme", ccName: "IT", amountMinor: 70_000, currency: "USD" });
    await approvedInvoice({ supplierName: "Acme", ccName: "IT", amountMinor: 30_000 });

    const rows = (await spendByGroup({ groupBy: "supplier" })).filter((r) => r.key === "Acme");
    expect(rows).toHaveLength(2);
    expect(rows.find((r) => r.currency === "EUR")).toMatchObject({ totalMinor: 130_000, documentCount: 2 });
    expect(rows.find((r) => r.currency === "USD")).toMatchObject({ totalMinor: 70_000, documentCount: 1 });
  });
});

describe("spendByGroup date validation", () => {
  const bad = [
    "2026-01-01'; DROP TABLE invoices; --",
    "2026-01-01' OR '1'='1",
    "2026-02-31",
    "2026-13-01",
    "01/02/2026",
    "",
  ];

  it.each(bad)("rejects from=%j with VALIDATION (HTTP 400)", async (value) => {
    const err = await spendByGroup({ groupBy: "supplier", from: value }).catch((e) => e);
    expect(err).toMatchObject({ code: "VALIDATION" });
    expect((await errorToResponse(err)).status).toBe(400);
  });

  it("rejects a stacked-statement payload in to", async () => {
    await expect(
      spendByGroup({ groupBy: "month", to: "2026-01-01'; DELETE FROM invoices; --" }),
    ).rejects.toMatchObject({ code: "VALIDATION" });
  });

  it("rejects an unknown groupBy", async () => {
    await expect(
      spendByGroup({ groupBy: "s.name; DROP TABLE x" as never }),
    ).rejects.toMatchObject({ code: "VALIDATION" });
  });

  it("still accepts valid dates", async () => {
    await approvedInvoice({ supplierName: "A", ccName: "IT", amountMinor: 1_000 });
    const today = new Date().toISOString().slice(0, 10);
    const rows = await spendByGroup({ groupBy: "supplier", from: "2020-01-01", to: today });
    expect(rows[0]).toMatchObject({ key: "A", totalMinor: 1_000 });
  });
});

describe("analyticsSummary", () => {
  it("returns KPI block", async () => {
    await approvedInvoice({ supplierName: "Acme", ccName: "IT", amountMinor: 250_000 });
    const s = await analyticsSummary();
    expect(s.totals).toEqual([{ currency: "EUR", totalMinor: 250_000, invoiceCount: 1 }]);
    expect(s.topSuppliers).toEqual([{ key: "Acme", currency: "EUR", totalMinor: 250_000 }]);
  });

  it("returns one total per currency and never a cross-currency sum", async () => {
    await approvedInvoice({ supplierName: "Acme", ccName: "IT", amountMinor: 250_000 });
    await approvedInvoice({ supplierName: "Globex", ccName: "IT", amountMinor: 90_000, currency: "USD" });
    const s = await analyticsSummary();
    expect(s.totals).toEqual([
      { currency: "EUR", totalMinor: 250_000, invoiceCount: 1 },
      { currency: "USD", totalMinor: 90_000, invoiceCount: 1 },
    ]);
    expect(s.topSuppliers.map((t) => `${t.currency}:${t.key}`)).toEqual(["EUR:Acme", "USD:Globex"]);
    expect(s).not.toHaveProperty("approvedTotalMinor");
  });
});

afterAll(async () => {
  await pool.end();
});

describe("monthlyBudgetOverview", () => {
  it("ignores archived budgets in totals and in the featured cost center", async () => {
    const [live, gone] = await db.insert(costCenters).values([{ name: "Live" }, { name: "Gone" }]).returning();
    await db.insert(budgets).values([
      { costCenterId: live.id, yearMonth: "2026-11", budgetedMinor: 1_000, currency: "EUR" },
      { costCenterId: gone.id, yearMonth: "2026-11", budgetedMinor: 9_000, currency: "EUR", archivedAt: new Date() },
    ]);

    const overview = await monthlyBudgetOverview("2026-11");

    expect(overview.totals).toEqual([{ currency: "EUR", budget_minor: "1000", reserved_minor: "0" }]);
    expect(overview.featured).toEqual({ cc: "Live", currency: "EUR" });
  });
});
