import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { asc, eq } from "drizzle-orm";
import { db, pool } from "@/lib/db";
import {
  approvalRules,
  auditEvents,
  budgetReservations,
  budgets,
  costCenters,
  integrationEvents,
  invoiceApprovals,
  invoiceLines,
  invoices,
  poLines,
  purchaseOrders,
  receiptLines,
  receipts,
  users,
} from "@/lib/db/schema";
import { seedOrg, truncateAll } from "@/lib/testing/seed";
import { legacyToken } from "@/lib/testing/tokens";
import {
  approveInvoice,
  createInvoice,
  matchInvoiceById,
  setInvoiceTerms,
  type CreateInvoiceInput,
} from "@/lib/services/p2p";
import { getInvoice, listInvoices, parseListQuery } from "@/lib/services/reads";
import { analyticsSummary, spendByGroup } from "@/lib/services/analytics";
import { accrualsReport } from "@/lib/services/accruals";
import { runWithToken } from "@/lib/services/actor-context";
import { invoiceToCsv } from "@/lib/integrations/csv";
import { invoiceEventToQboBill } from "@/lib/integrations/qbo";
import { POST as approveRoute } from "@/app/api/v1/invoices/[id]/approve/route";

beforeEach(truncateAll);
afterAll(() => pool.end());

type Org = Awaited<ReturnType<typeof seedOrg>>;
type Line = CreateInvoiceInput["lines"][number];

const line = (s: Org, over: Partial<Line> = {}): Line => ({
  description: "Consulting",
  quantity: 1,
  unitPriceMinor: 80_000,
  costCenterId: s.cc.id,
  ...over,
});

const noOrder = (s: Org, over: Partial<CreateInvoiceInput> = {}): CreateInvoiceInput => ({
  supplierId: s.supplier.id,
  number: "NP-1",
  currency: "EUR",
  issueDate: `${s.yearMonth}-15`,
  lines: [line(s)],
  ...over,
});

async function secondCostCenter(yearMonth: string, budgetedMinor: number, currency = "EUR") {
  const [cc] = await db.insert(costCenters).values({ name: "Facilities" }).returning();
  await db.insert(budgets).values({ costCenterId: cc.id, yearMonth, budgetedMinor, currency });
  return cc;
}

async function admin() {
  const [row] = await db
    .insert(users)
    .values({ name: "Ada Admin", email: `ada-${crypto.randomUUID()}@hex.test`, role: "ADMIN" })
    .returning();
  return row;
}

const storedInvoices = () => db.select().from(invoices);
const steps = (invoiceId: string) =>
  db.select().from(invoiceApprovals).where(eq(invoiceApprovals.invoiceId, invoiceId)).orderBy(asc(invoiceApprovals.sequence));
const events = () => db.select().from(integrationEvents).where(eq(integrationEvents.eventType, "INVOICE_APPROVED"));
const audits = async (action: string) => db.select().from(auditEvents).where(eq(auditEvents.action, action));

async function expectNothingApproved(invoiceId: string) {
  const [inv] = await db.select().from(invoices).where(eq(invoices.id, invoiceId));
  expect(inv.status).toBe("MATCHED");
  expect((await steps(invoiceId)).map((st) => st.decidedAt)).toEqual([null]);
  expect(await db.select().from(budgetReservations)).toEqual([]);
  expect(await audits("APPROVAL_STEP_APPROVED")).toEqual([]);
  expect(await events()).toEqual([]);
}

describe("creating an invoice", () => {
  it("creating an invoice requires FINANCE or ADMIN", async () => {
    const s = await seedOrg();
    for (const actor of [s.requester, s.manager]) {
      await expect(createInvoice(noOrder(s), actor.id)).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(
        createInvoice(noOrder(s, { purchaseOrderId: crypto.randomUUID(), lines: [{ quantity: 1, unitPriceMinor: 1 }] }), actor.id),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
    expect(await storedInvoices()).toEqual([]);
    await createInvoice(noOrder(s, { number: "F-1" }), s.finance.id);
    await createInvoice(noOrder(s, { number: "A-1" }), (await admin()).id);
    expect(await storedInvoices()).toHaveLength(2);
  });

  it("an invoice without a purchase order needs a currency, an issue date and a cost center and description on every line", async () => {
    const s = await seedOrg();
    const [archived] = await db.insert(costCenters).values({ name: "Old", archivedAt: new Date() }).returning();
    const bad: Partial<CreateInvoiceInput>[] = [
      { currency: undefined },
      { currency: "EURO" },
      { issueDate: undefined },
      { lines: [line(s, { description: undefined })] },
      { lines: [line(s, { description: "   " })] },
      { lines: [line(s, { description: "x".repeat(501) })] },
      { lines: [line(s), line(s, { costCenterId: undefined })] },
      { lines: [line(s, { costCenterId: "not-a-uuid" })] },
      { lines: [line(s, { costCenterId: crypto.randomUUID() })] },
      { lines: [line(s, { costCenterId: archived.id })] },
      { lines: [line(s, { poLineId: crypto.randomUUID() })] },
      { lines: [line(s, { amountMinor: 100 })] },
      { lines: [line(s, { quantity: 2, unitPriceMinor: 1_500_000_000 })] },
    ];
    for (const over of bad) {
      await expect(createInvoice(noOrder(s, over), s.finance.id), JSON.stringify(over)).rejects.toMatchObject({
        code: "VALIDATION",
      });
    }
    await expect(
      createInvoice(noOrder(s, { purchaseOrderId: crypto.randomUUID() }), s.finance.id),
    ).rejects.toMatchObject({ code: "VALIDATION", message: expect.stringContaining("costCenterId") });
    expect(await storedInvoices()).toEqual([]);
  });

  it("an invoice without a purchase order is stored MATCHED with one approval step per rule of its amount band", async () => {
    const s = await seedOrg();
    const two = await createInvoice(noOrder(s, { number: "B-2", currency: "eur", lines: [line(s, { unitPriceMinor: 50_000 })] }), s.finance.id);
    expect(two).toMatchObject({ status: "MATCHED", currency: "EUR", purchaseOrderId: null });
    expect((await steps(two.id)).map((st) => [st.sequence, st.approverRole, st.ruleId])).toEqual([
      [0, "MANAGER", s.rules[0].id],
      [1, "FINANCE", s.rules[1].id],
    ]);
    const one = await createInvoice(noOrder(s, { number: "B-1" }), s.finance.id);
    expect((await steps(one.id)).map((st) => st.approverRole)).toEqual(["FINANCE"]);
    const [stored] = await db.select().from(invoiceLines).where(eq(invoiceLines.invoiceId, one.id));
    expect(stored).toMatchObject({ description: "Consulting", costCenterId: s.cc.id, poLineId: null, amountMinor: null });
  });

  it("creating an invoice without a purchase order fails when no approval rule covers its currency", async () => {
    const s = await seedOrg();
    await expect(createInvoice(noOrder(s, { currency: "CZK" }), s.finance.id)).rejects.toMatchObject({
      code: "INVALID_STATE",
      message: "No approval rules configured",
    });
    await db.insert(approvalRules).values({ sequence: 1, minMinor: 100_000, approverRole: "FINANCE", currency: "USD" });
    await expect(createInvoice(noOrder(s, { currency: "USD" }), s.finance.id)).rejects.toMatchObject({
      code: "INVALID_STATE",
      message: "No approval rule matches this amount",
    });
    expect(await storedInvoices()).toEqual([]);
  });
});

describe("approving an invoice without a purchase order", () => {
  it("match refuses an invoice without a purchase order", async () => {
    const s = await seedOrg();
    const inv = await createInvoice(noOrder(s), s.finance.id);
    await expect(matchInvoiceById(inv.id, s.finance.id)).rejects.toMatchObject({
      code: "INVALID_STATE",
      message: "An invoice without a purchase order has nothing to match",
    });
  });

  it("a step is refused for a role that is not the step role or ADMIN", async () => {
    const s = await seedOrg();
    const inv = await createInvoice(noOrder(s, { lines: [line(s, { unitPriceMinor: 50_000 })] }), s.finance.id);
    for (const actor of [s.requester, s.finance]) {
      await expect(approveInvoice(inv.id, actor.id)).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
    expect(await approveInvoice(inv.id, s.manager.id)).toEqual({ status: "MATCHED", pendingSteps: 1 });
    await expect(approveInvoice(inv.id, s.manager.id)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await approveInvoice(inv.id, (await admin()).id)).toEqual({ status: "APPROVED" });
    expect(await audits("APPROVAL_STEP_APPROVED")).toHaveLength(2);
    expect(await audits("APPROVED")).toHaveLength(1);
    await expect(approveInvoice(inv.id, s.finance.id)).rejects.toMatchObject({ code: "INVALID_STATE" });
  });

  it("the last step approves the invoice and consumes each cost center budget of the issue month", async () => {
    const s = await seedOrg();
    await db.insert(budgets).values({ costCenterId: s.cc.id, yearMonth: "2026-03", budgetedMinor: 500_000 });
    const other = await secondCostCenter("2026-03", 500_000);
    const inv = await createInvoice(
      noOrder(s, {
        issueDate: "2026-03-31",
        lines: [
          line(s, { quantity: 2, unitPriceMinor: 30_000 }),
          line(s, { unitPriceMinor: 5_000 }),
          line(s, { unitPriceMinor: 7_000, costCenterId: other.id }),
        ],
      }),
      s.finance.id,
    );
    await approveInvoice(inv.id, (await admin()).id);
    const reservations = await db.select().from(budgetReservations);
    const march = await db.select().from(budgets).where(eq(budgets.yearMonth, "2026-03"));
    expect(
      reservations
        .map((r) => [march.find((b) => b.id === r.budgetId)?.costCenterId, r.amountMinor, r.invoiceId, r.purchaseOrderId])
        .sort(),
    ).toEqual(
      [
        [s.cc.id, 65_000, inv.id, null],
        [other.id, 7_000, inv.id, null],
      ].sort(),
    );
    const [row] = await storedInvoices();
    expect(row.status).toBe("APPROVED");
  });

  it("approval writes nothing when a budget is missing, too small or in another currency", async () => {
    const s = await seedOrg();
    const other = await secondCostCenter(s.yearMonth, 100);
    const inv = await createInvoice(
      noOrder(s, { lines: [line(s), line(s, { unitPriceMinor: 500, costCenterId: other.id })] }),
      s.finance.id,
    );
    await expect(approveInvoice(inv.id, (await admin()).id)).rejects.toMatchObject({
      code: "BUDGET_EXCEEDED",
      details: { availableMinor: 100, costCenterId: other.id, costCenter: "Facilities" },
    });
    await expectNothingApproved(inv.id);

    await db.update(budgets).set({ currency: "CZK", budgetedMinor: 100_000 }).where(eq(budgets.costCenterId, other.id));
    await expect(approveInvoice(inv.id, (await admin()).id)).rejects.toMatchObject({
      code: "INVALID_STATE",
      message: expect.stringMatching(/CZK.*EUR/),
    });
    await expectNothingApproved(inv.id);

    await db.delete(budgets).where(eq(budgets.costCenterId, other.id));
    await expect(approveInvoice(inv.id, (await admin()).id)).rejects.toMatchObject({
      code: "INVALID_STATE",
      message: `No budget set for Facilities in ${s.yearMonth}`,
    });
    await expectNothingApproved(inv.id);
  });

  it("an invoice whose issue date was cleared cannot be approved", async () => {
    const s = await seedOrg();
    const inv = await createInvoice(noOrder(s), s.finance.id);
    await setInvoiceTerms(inv.id, { issueDate: null }, s.finance.id);
    await expect(approveInvoice(inv.id, (await admin()).id)).rejects.toMatchObject({ code: "INVALID_STATE" });
    await expectNothingApproved(inv.id);
  });

  it("two concurrent final approvals consume the budget once", async () => {
    const s = await seedOrg();
    const inv = await createInvoice(noOrder(s), s.finance.id);
    const second = await admin();
    const results = await Promise.allSettled([
      approveInvoice(inv.id, (await admin()).id),
      approveInvoice(inv.id, second.id),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const lost = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
    expect(lost.reason).toMatchObject({ code: "INVALID_STATE" });
    expect(await db.select().from(budgetReservations)).toHaveLength(1);
    expect(await events()).toHaveLength(1);
  });

  it("an API token cannot approve an invoice, also a legacy:full token", async () => {
    const s = await seedOrg();
    const inv = await createInvoice(noOrder(s), s.finance.id);
    await expect(
      runWithToken({ id: "t", kind: "user", label: null }, () => approveInvoice(inv.id, s.finance.id)),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    const token = await legacyToken(s.finance.id);
    const response = await approveRoute(
      new Request("http://localhost/api/v1/invoices/x/approve", {
        method: "POST",
        headers: { authorization: `Bearer ${token.plaintext}` },
      }),
      { params: Promise.resolve({ id: inv.id }) },
    );
    expect(response.status).toBe(403);
    expect((await response.json()).error.message).toContain("session");
    await expectNothingApproved(inv.id);
  });
});

describe("reading an invoice without a purchase order", () => {
  async function approved(s: Org) {
    const other = await secondCostCenter(s.yearMonth, 500_000);
    const inv = await createInvoice(
      noOrder(s, {
        lines: [
          line(s, { description: "Audit", taxRateBps: 1000 }),
          line(s, { description: "Cleaning", unitPriceMinor: 2_000, costCenterId: other.id, taxRateBps: 1000 }),
        ],
      }),
      s.finance.id,
    );
    await approveInvoice(inv.id, (await admin()).id);
    return { inv, other };
  }

  it("list and detail read an invoice without a purchase order", async () => {
    const s = await seedOrg();
    const { inv, other } = await approved(s);
    const detail = await getInvoice(inv.id);
    expect(detail).toMatchObject({ currency: "EUR", purchaseOrderId: null, totalMinor: 82_000, taxMinor: 8_200 });
    expect(detail.lines.map((l) => [l.description, l.costCenterId, l.costCenter, l.lineTotalMinor])).toEqual([
      ["Audit", s.cc.id, s.cc.name, 80_000],
      ["Cleaning", other.id, "Facilities", 2_000],
    ]);
    expect(detail.approvalSteps).toEqual([
      { sequence: 0, role: "FINANCE", decidedBy: "Finance Fiona", decidedById: expect.any(String), decidedAt: expect.anything() },
    ]);
    const [listed] = await listInvoices(parseListQuery("http://x/i", "invoice"));
    expect(listed).toMatchObject({ currency: "EUR", purchaseOrderId: null, totalMinor: 82_000, grossMinor: 90_200 });
  });

  it("spend by cost center counts a no-order line under its own cost center", async () => {
    const s = await seedOrg();
    await approved(s);
    const rows = await spendByGroup({ groupBy: "costCenter" });
    expect(rows.map((r) => [r.key, r.currency, r.totalMinor, r.documentCount])).toEqual([
      [s.cc.name, "EUR", 80_000, 1],
      ["Facilities", "EUR", 2_000, 1],
    ]);
    expect((await spendByGroup({ groupBy: "category" })).map((r) => [r.totalMinor, r.documentCount])).toEqual([[82_000, 1]]);
    expect((await analyticsSummary()).totals).toEqual([{ currency: "EUR", totalMinor: 82_000, invoiceCount: 1 }]);
  });

  it("an invoice without a purchase order leaves the accruals report unchanged", async () => {
    const s = await seedOrg();
    const [po] = await db.insert(purchaseOrders).values({ supplierId: s.supplier.id, costCenterId: s.cc.id }).returning();
    const [poLine] = await db
      .insert(poLines)
      .values({ purchaseOrderId: po.id, description: "Open order", quantityOrdered: 2, unitPriceMinor: 500 })
      .returning();
    const [receipt] = await db.insert(receipts).values({ purchaseOrderId: po.id }).returning();
    await db.insert(receiptLines).values({ receiptId: receipt.id, poLineId: poLine.id, quantityReceived: 1 });
    const before = await accrualsReport({ groupBy: "costCenter" });
    expect(before.rows).toHaveLength(1);
    await approved(s);
    expect(await accrualsReport({ groupBy: "costCenter" })).toEqual(before);
  });

  it("INVOICE_APPROVED carries a null purchaseOrderId, the CSV cell is empty and the QBO bill has no purchase order link", async () => {
    const s = await seedOrg();
    const { inv } = await approved(s);
    const [event] = await events();
    const payload = event.payload as Record<string, unknown>;
    expect(payload).toMatchObject({
      invoiceId: inv.id,
      purchaseOrderId: null,
      currency: "EUR",
      totalMinor: 82_000,
      taxMinor: 8_200,
      grossMinor: 90_200,
    });
    const integrationEvent = { id: event.id, type: "INVOICE_APPROVED" as const, payload };
    const [header, row] = invoiceToCsv(integrationEvent).split("\n").map((l) => l.split(","));
    expect(row[header.indexOf("purchase_order")]).toBe("");
    expect(invoiceEventToQboBill(integrationEvent, "V1").Links).toEqual([{ HexProcureInvoiceId: inv.id }]);
  });
});
