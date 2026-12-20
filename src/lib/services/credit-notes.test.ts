import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { eq, sql } from "drizzle-orm";
import pg from "pg";
import { db, pool } from "@/lib/db";
import {
  approvals,
  auditEvents,
  budgetReservations,
  budgets,
  costCenters,
  integrationEvents,
  invoices,
  requisitionLines,
  users,
} from "@/lib/db/schema";
import { createRequisitionWithLine, seedOrg, truncateAll } from "@/lib/testing/seed";
import {
  addReceipt,
  approveInvoice,
  createInvoice,
  createPurchaseOrder,
  decideApproval,
  matchInvoiceById,
  recordInvoicePayment,
  revertInvoicePayment,
  setInvoiceTerms,
  submitRequisition,
  type CreateInvoiceInput,
} from "@/lib/services/p2p";
import { getInvoice, getPurchaseOrder, listInvoices, parseListQuery } from "@/lib/services/reads";
import { analyticsSummary, spendByGroup } from "@/lib/services/analytics";
import { accrualsReport } from "@/lib/services/accruals";
import { runWithToken } from "@/lib/services/actor-context";

beforeEach(truncateAll);
afterAll(() => pool.end());

type Org = Awaited<ReturnType<typeof seedOrg>>;

async function admin() {
  const [row] = await db
    .insert(users)
    .values({ name: "Ada Admin", email: `ada-${crypto.randomUUID()}@hex.test`, role: "ADMIN" })
    .returning();
  return row;
}

/** The person who enters a document cannot approve it, so the approver is a second FINANCE user. */
async function financeTwo() {
  const [row] = await db
    .insert(users)
    .values({ name: "Finn Finance", email: `finn-${crypto.randomUUID()}@hex.test`, role: "FINANCE" })
    .returning();
  return row;
}

async function approveFully(invoiceId: string) {
  const ada = await admin();
  while ((await approveInvoice(invoiceId, ada.id)).status !== "APPROVED");
}

/** 10 received at 1999, invoiced, matched and approved. */
async function orderInvoice(taxRateBps: number | null = null, service = false) {
  const s = await seedOrg();
  const req = await createRequisitionWithLine(s.requester.id, s.supplier.id, s.cc.id, 10, 1999);
  await submitRequisition(req.id, s.requester.id);
  const [approval] = await db.select().from(approvals);
  await decideApproval(approval.id, s.manager.id, "approve");
  const po = await createPurchaseOrder(req.id, s.manager.id);
  const [poLine] = (await db.execute(sql`SELECT id FROM po_lines WHERE purchase_order_id = ${po.purchaseOrderId}`)).rows as { id: string }[];
  if (service) await db.execute(sql`UPDATE po_lines SET kind = 'SERVICE' WHERE id = ${poLine.id}`);
  await addReceipt(po.purchaseOrderId, [service ? { poLineId: poLine.id, accepted: true, quantityReceived: 0 } : { poLineId: poLine.id, quantityReceived: 10 }], s.requester.id);
  const invoice = await createInvoice(
    {
      supplierId: s.supplier.id,
      purchaseOrderId: po.purchaseOrderId,
      number: "INV-1",
      lines: [
        service
          ? { poLineId: poLine.id, quantity: 1, unitPriceMinor: 19_990, amountMinor: 19_990, taxRateBps }
          : { poLineId: poLine.id, quantity: 10, unitPriceMinor: 1999, taxRateBps },
      ],
    },
    s.finance.id,
  );
  await matchInvoiceById(invoice.id, s.finance.id);
  await approveInvoice(invoice.id, (await financeTwo()).id);
  return { s, orderId: po.purchaseOrderId, poLineId: poLine.id, invoice };
}

/** 30 000 on IT and 10 000 on Facilities, approved, so both budgets are consumed. */
async function noOrderInvoice() {
  const s = await seedOrg();
  const [facilities] = await db.insert(costCenters).values({ name: "Facilities" }).returning();
  await db.insert(budgets).values({ costCenterId: facilities.id, yearMonth: s.yearMonth, budgetedMinor: 100_000 });
  const invoice = await createInvoice(
    {
      supplierId: s.supplier.id,
      number: "NP-1",
      currency: "EUR",
      issueDate: `${s.yearMonth}-15`,
      lines: [
        { description: "Consulting", quantity: 3, unitPriceMinor: 10_000, costCenterId: s.cc.id },
        { description: "Cleaning", quantity: 1, unitPriceMinor: 10_000, costCenterId: facilities.id },
      ],
    },
    s.finance.id,
  );
  await approveFully(invoice.id);
  return { s, facilities, invoice };
}

type Line = CreateInvoiceInput["lines"][number];

/** Order lines A and B, 10 each at 1999. A is billed as 5 at 2030 and 5 at 1968, both within price tolerance. */
async function twoPriceInvoice() {
  const s = await seedOrg();
  const req = await createRequisitionWithLine(s.requester.id, s.supplier.id, s.cc.id, 10, 1999);
  await db.insert(requisitionLines).values({ requisitionId: req.id, description: "Docks", quantity: 10, unitPriceMinor: 1999 });
  await submitRequisition(req.id, s.requester.id);
  const [approval] = await db.select().from(approvals);
  await decideApproval(approval.id, s.manager.id, "approve");
  const po = await createPurchaseOrder(req.id, s.manager.id);
  const [a, b] = (
    await db.execute(sql`SELECT id FROM po_lines WHERE purchase_order_id = ${po.purchaseOrderId} ORDER BY description DESC`)
  ).rows as { id: string }[];
  await addReceipt(po.purchaseOrderId, [a, b].map((l) => ({ poLineId: l.id, quantityReceived: 10 })), s.requester.id);
  const at = (poLineId: string, quantity: number, unitPriceMinor: number) => ({ poLineId, quantity, unitPriceMinor });
  const invoice = await createInvoice(
    {
      supplierId: s.supplier.id,
      purchaseOrderId: po.purchaseOrderId,
      number: "INV-2P",
      lines: [at(a.id, 5, 2030), at(a.id, 5, 1968), at(b.id, 10, 1999)],
    },
    s.finance.id,
  );
  expect((await matchInvoiceById(invoice.id, s.finance.id)).status).toBe("MATCHED");
  await approveInvoice(invoice.id, (await financeTwo()).id);
  return { s, a: a.id, invoice, at };
}

const credit = (s: Org, creditedInvoiceId: string, lines: Line[], over: Partial<CreateInvoiceInput> = {}) =>
  createInvoice(
    { kind: "CREDIT_NOTE", creditedInvoiceId, supplierId: s.supplier.id, number: `CN-${crypto.randomUUID()}`, lines, ...over },
    s.finance.id,
  );

const goods = (poLineId: string, quantity: number): Line => ({ poLineId, quantity, unitPriceMinor: 1999 });
const coded = (costCenterId: string, unitPriceMinor: number): Line => ({
  description: "Refund",
  quantity: 1,
  unitPriceMinor,
  costCenterId,
});
const row = async (id: string) => (await db.select().from(invoices).where(eq(invoices.id, id)))[0];
const events = async (type: string) => (await db.select().from(integrationEvents)).filter((e) => e.eventType === type);
const reserved = async (costCenterId: string) => {
  const { rows } = await db.execute(sql`
    SELECT COALESCE(SUM(br.amount_minor), 0)::int AS total
    FROM budget_reservations br JOIN budgets b ON b.id = br.budget_id WHERE b.cost_center_id = ${costCenterId}`);
  return rows[0].total as number;
};

describe("creating a credit note", () => {
  it("a credit note needs an APPROVED invoice of the same supplier and takes its currency", async () => {
    const { s, orderId, poLineId, invoice } = await orderInvoice();
    const lines = [goods(poLineId, 1)];
    await expect(credit(s, crypto.randomUUID(), lines)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(credit(s, "nope", lines)).rejects.toMatchObject({ code: "VALIDATION" });
    await expect(credit(s, invoice.id, lines, { supplierId: crypto.randomUUID() })).rejects.toMatchObject({ code: "VALIDATION" });
    await db.update(invoices).set({ status: "MATCHED" }).where(eq(invoices.id, invoice.id));
    await expect(credit(s, invoice.id, lines)).rejects.toMatchObject({ code: "INVALID_STATE" });
    await db.update(invoices).set({ status: "APPROVED", currency: "CZK" }).where(eq(invoices.id, invoice.id));

    const note = await credit(s, invoice.id, lines, { currency: "USD" });
    expect(note).toMatchObject({
      kind: "CREDIT_NOTE",
      status: "PENDING",
      currency: "CZK",
      purchaseOrderId: orderId,
      creditedInvoiceId: invoice.id,
    });
    await expect(credit(s, note.id, lines)).rejects.toMatchObject({ code: "VALIDATION" });
    await expect(
      createInvoice({ creditedInvoiceId: invoice.id, supplierId: s.supplier.id, purchaseOrderId: orderId, number: "X", lines }, s.finance.id),
    ).rejects.toMatchObject({ code: "VALIDATION" });
    await expect(
      createInvoice({ kind: "REFUND" as never, supplierId: s.supplier.id, purchaseOrderId: orderId, number: "X", lines }, s.finance.id),
    ).rejects.toMatchObject({ code: "VALIDATION" });
  });

  it("takes only lines the credited invoice billed, and no payment terms", async () => {
    const { s, poLineId, invoice } = await orderInvoice();
    for (const lines of [
      [goods(crypto.randomUUID(), 1)],
      [{ quantity: 1, unitPriceMinor: 1999 }],
      [{ ...goods(poLineId, 1), costCenterId: s.cc.id }],
    ]) {
      await expect(credit(s, invoice.id, lines)).rejects.toMatchObject({ code: "VALIDATION" });
    }
    for (const terms of [{ dueDate: `${s.yearMonth}-28` }, { paymentTermsDays: 14 }]) {
      await expect(credit(s, invoice.id, [goods(poLineId, 1)], terms)).rejects.toMatchObject({ code: "VALIDATION" });
    }
    await expect(
      createInvoice(
        { kind: "CREDIT_NOTE", creditedInvoiceId: invoice.id, supplierId: s.supplier.id, number: "CN-M", lines: [goods(poLineId, 1)] },
        s.manager.id,
      ),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await db.select().from(invoices)).toHaveLength(1);
  });

  it("a goods credit keeps the billed unit price, so quantity never comes off without its amount", async () => {
    const { s, poLineId, invoice } = await orderInvoice();
    for (const unitPriceMinor of [0, 1, 1998, 2000]) {
      await expect(credit(s, invoice.id, [{ poLineId, quantity: 10, unitPriceMinor }])).rejects.toMatchObject({
        code: "VALIDATION",
        message: expect.stringContaining("unit price"),
      });
    }
  });

  it("a service credit line with a quantity other than 1 is refused", async () => {
    const { s, poLineId, invoice } = await orderInvoice(null, true);
    await expect(credit(s, invoice.id, [{ poLineId, quantity: 2, unitPriceMinor: 1000 }])).rejects.toMatchObject({ code: "VALIDATION" });
  });

  it("without an order needs a cost center the credited invoice used and a description", async () => {
    const { s, invoice } = await noOrderInvoice();
    const [other] = await db.insert(costCenters).values({ name: "Other" }).returning();
    for (const lines of [
      [coded(other.id, 1)],
      [{ description: "Refund", quantity: 1, unitPriceMinor: 1 }],
      [{ quantity: 1, unitPriceMinor: 1, costCenterId: s.cc.id }],
      [{ ...coded(s.cc.id, 1), amountMinor: 1 }],
      [{ ...coded(s.cc.id, 1), poLineId: crypto.randomUUID() }],
    ]) {
      await expect(credit(s, invoice.id, lines)).rejects.toMatchObject({ code: "VALIDATION" });
    }
    await expect(credit(s, invoice.id, [coded(s.cc.id, 1)])).resolves.toMatchObject({ status: "PENDING", currency: "EUR" });
  });

  it("a negative amount is refused on every kind", async () => {
    const { s, orderId, poLineId, invoice } = await orderInvoice();
    const negatives: Line[] = [
      { ...goods(poLineId, 1), quantity: -1 },
      { ...goods(poLineId, 1), unitPriceMinor: -1 },
      { ...goods(poLineId, 1), amountMinor: -1 },
    ];
    for (const line of negatives) {
      await expect(credit(s, invoice.id, [line])).rejects.toMatchObject({ code: "VALIDATION" });
      await expect(
        createInvoice({ supplierId: s.supplier.id, purchaseOrderId: orderId, number: "NEG", lines: [line] }, s.finance.id),
      ).rejects.toMatchObject({ code: "VALIDATION" });
    }
    await expect(credit(s, invoice.id, [goods(poLineId, 1)], { statedTaxMinor: -1 })).rejects.toMatchObject({ code: "VALIDATION" });
  });
});

describe("matching a credit note", () => {
  it("a credit note cannot exceed what is left uncredited on the invoice", async () => {
    const { s, poLineId, invoice } = await orderInvoice();
    const first = await credit(s, invoice.id, [goods(poLineId, 6)]);
    expect((await matchInvoiceById(first.id, s.finance.id)).status).toBe("MATCHED");
    // Matching again must not count the note against itself.
    expect((await matchInvoiceById(first.id, s.finance.id)).status).toBe("MATCHED");

    const second = await credit(s, invoice.id, [goods(poLineId, 5)]);
    const result = await matchInvoiceById(second.id, s.finance.id);
    expect(result.status).toBe("EXCEPTION");
    expect(result.exceptions.map((e) => e.type)).toEqual(["OVER_CREDITED", "OVER_CREDITED"]);
    expect((await row(second.id)).status).toBe("EXCEPTION");
    expect(await events("INVOICE_EXCEPTION")).toHaveLength(1);
    await expect(approveInvoice(second.id, s.finance.id)).rejects.toMatchObject({ code: "INVALID_STATE" });

    const rest = await credit(s, invoice.id, [goods(poLineId, 4)]);
    expect((await matchInvoiceById(rest.id, s.finance.id)).status).toBe("MATCHED");
  });

  it("cannot take more quantity at a unit price than the invoice billed at that price", async () => {
    const { s, a, invoice, at } = await twoPriceInvoice();
    const matched = async (lines: Line[]) => {
      const note = await credit(s, invoice.id, lines);
      return (await matchInvoiceById(note.id, s.finance.id)).status;
    };
    // All 10 at the lower price would free all the quantity but not all the amount (attack X9).
    expect(await matched([at(a, 10, 1968)])).toBe("EXCEPTION");
    // All 10 at the higher price would credit more than the line billed (attack X2).
    expect(await matched([at(a, 10, 2030)])).toBe("EXCEPTION");
    expect(await matched([at(a, 5, 1968)])).toBe("MATCHED");
    // The earlier committed note has used up this price.
    expect(await matched([at(a, 1, 1968)])).toBe("EXCEPTION");
    expect(await matched([at(a, 5, 2030)])).toBe("MATCHED");
  });

  it("caps a no-order credit note per cost center", async () => {
    const { s, facilities, invoice } = await noOrderInvoice();
    const note = await credit(s, invoice.id, [coded(facilities.id, 10_001)]);
    expect((await matchInvoiceById(note.id, s.finance.id)).exceptions).toMatchObject([
      { type: "OVER_CREDITED", figures: { actual: 10_001, expected: 10_000 } },
    ]);
  });

  it("two concurrent credit notes cannot both take the last uncredited amount", async () => {
    const { s, invoice } = await noOrderInvoice();
    const notes = [await credit(s, invoice.id, [coded(s.cc.id, 30_000)]), await credit(s, invoice.id, [coded(s.cc.id, 30_000)])];
    const holder = new pg.Client({ connectionString: process.env.DATABASE_URL });
    await holder.connect();
    let results: { status: string }[] = [];
    try {
      await holder.query("BEGIN");
      await holder.query("SELECT id FROM invoices WHERE id = $1 FOR UPDATE", [invoice.id]);
      let settled = 0;
      const matches = Promise.all(
        notes.map((n) => matchInvoiceById(n.id, s.finance.id).finally(() => settled++)),
      );
      const blocked = async () =>
        (
          await db.execute(sql`
            SELECT count(*)::int AS n FROM pg_locks l JOIN pg_stat_activity a ON a.pid = l.pid
            WHERE NOT l.granted AND a.datname = current_database()`)
        ).rows[0].n as number;
      while (settled < 2 && (await blocked()) !== 2);
      await holder.query("COMMIT");
      results = await matches;
    } finally {
      await holder.end();
    }
    expect(results.map((r) => r.status).sort()).toEqual(["EXCEPTION", "MATCHED"]);
  });
});

describe("creating beside a concurrent match", () => {
  it("a concurrent create takes the credited invoice before the order, so it cannot deadlock a match", async () => {
    const { s, orderId, poLineId, invoice } = await orderInvoice();
    const holder = new pg.Client({ connectionString: process.env.DATABASE_URL });
    await holder.connect();
    try {
      // What a sibling credit note match holds first; it takes the order next.
      await holder.query("BEGIN");
      await holder.query("SELECT id FROM invoices WHERE id = $1 FOR UPDATE", [invoice.id]);
      let settled = false;
      const created = credit(s, invoice.id, [goods(poLineId, 1)]).finally(() => {
        settled = true;
      });
      const blocked = async () =>
        (
          await db.execute(sql`
            SELECT count(*)::int AS n FROM pg_locks l JOIN pg_stat_activity a ON a.pid = l.pid
            WHERE NOT l.granted AND a.datname = current_database()`)
        ).rows[0].n as number;
      while (!settled && (await blocked()) !== 1);
      const order = holder.query("SELECT id FROM purchase_orders WHERE id = $1 FOR UPDATE NOWAIT", [orderId]);
      await expect(order).resolves.toMatchObject({ rowCount: 1 });
      await holder.query("COMMIT");
      await expect(created).resolves.toMatchObject({ status: "PENDING" });
    } finally {
      await holder.end();
    }
  });
});

describe("approving a credit note", () => {
  it("is for FINANCE or ADMIN in a session, once, from MATCHED", async () => {
    const { s, poLineId, invoice } = await orderInvoice(1900);
    const note = await credit(s, invoice.id, [{ ...goods(poLineId, 2), taxRateBps: 1900 }]);
    await expect(approveInvoice(note.id, s.finance.id)).rejects.toMatchObject({ code: "INVALID_STATE" });
    await matchInvoiceById(note.id, s.finance.id);
    for (const actor of [s.requester, s.manager]) {
      await expect(approveInvoice(note.id, actor.id)).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
    const token = { id: "t", kind: "user" as const, label: null };
    await expect(runWithToken(token, () => approveInvoice(note.id, s.finance.id))).rejects.toMatchObject({ code: "FORBIDDEN" });

    expect(await approveInvoice(note.id, (await financeTwo()).id)).toEqual({ status: "APPROVED" });
    await expect(approveInvoice(note.id, s.finance.id)).rejects.toMatchObject({ code: "INVALID_STATE" });
    await expect(matchInvoiceById(note.id, s.finance.id)).rejects.toMatchObject({ code: "INVALID_STATE" });
    const [event] = await events("CREDIT_NOTE_APPROVED");
    expect(event.payload).toEqual({
      creditNoteId: note.id,
      creditNoteNumber: note.number,
      creditedInvoiceId: invoice.id,
      creditedInvoiceNumber: "INV-1",
      supplier: s.supplier.name,
      supplierId: s.supplier.id,
      currency: "EUR",
      totalMinor: 3998,
      taxMinor: 760,
      grossMinor: 4758,
      purchaseOrderId: note.purchaseOrderId,
    });
    expect(await events("INVOICE_APPROVED")).toHaveLength(1);
    // The order invoice reserved nothing itself, so the note gives nothing back.
    expect((await db.select().from(budgetReservations)).filter((r) => r.invoiceId !== null)).toEqual([]);
    expect((await db.select().from(auditEvents).where(eq(auditEvents.entityId, note.id))).map((a) => a.action).sort()).toEqual([
      "APPROVED",
      "CREATED",
      "MATCHED",
    ]);
  });

  it("approving a credit note of a no-order invoice gives the budget back", async () => {
    const { s, facilities, invoice } = await noOrderInvoice();
    expect([await reserved(s.cc.id), await reserved(facilities.id)]).toEqual([30_000, 10_000]);
    const note = await credit(s, invoice.id, [coded(s.cc.id, 5_000), coded(facilities.id, 2_000), coded(s.cc.id, 1_000)]);
    await matchInvoiceById(note.id, s.finance.id);
    expect(await reserved(s.cc.id)).toBe(30_000);

    await approveInvoice(note.id, (await financeTwo()).id);
    expect([await reserved(s.cc.id), await reserved(facilities.id)]).toEqual([24_000, 8_000]);
    const rows = await db.select().from(budgetReservations).where(eq(budgetReservations.invoiceId, note.id));
    expect(rows.map((r) => r.amountMinor).sort((a, b) => a - b)).toEqual([-6_000, -2_000]);
  });
});

describe("what the other readers see", () => {
  it("a credited quantity can be invoiced again on the purchase order", async () => {
    const { s, orderId, poLineId, invoice } = await orderInvoice();
    const again = (number: string) =>
      createInvoice({ supplierId: s.supplier.id, purchaseOrderId: orderId, number, lines: [goods(poLineId, 2)] }, s.finance.id);
    const early = await again("INV-2");
    expect((await matchInvoiceById(early.id, s.finance.id)).status).toBe("EXCEPTION");

    const note = await credit(s, invoice.id, [goods(poLineId, 2)]);
    // A note that is not matched yet takes nothing off.
    expect((await getPurchaseOrder(orderId)).lines[0].quantityInvoiced).toBe(12);
    await matchInvoiceById(note.id, s.finance.id);
    // Matched is not enough: only an approved note gives order capacity back.
    expect((await getPurchaseOrder(orderId)).lines[0].quantityInvoiced).toBe(12);
    await approveInvoice(note.id, (await financeTwo()).id);
    expect((await getPurchaseOrder(orderId)).lines[0].quantityInvoiced).toBe(10);
    expect((await matchInvoiceById(early.id, s.finance.id)).status).toBe("MATCHED");
  });

  it("a matched credit note that is never approved frees nothing, so the same goods cannot be billed twice", async () => {
    for (const service of [false, true]) {
      await truncateAll();
      const { s, orderId, poLineId, invoice } = await orderInvoice(null, service);
      const everything: Line = service
        ? { poLineId, quantity: 1, unitPriceMinor: 19_990, amountMinor: 19_990 }
        : goods(poLineId, 10);
      const note = await credit(s, invoice.id, [everything]);
      expect((await matchInvoiceById(note.id, s.finance.id)).status).toBe("MATCHED");

      const again = await createInvoice(
        { supplierId: s.supplier.id, purchaseOrderId: orderId, number: "INV-2", lines: [everything] },
        s.finance.id,
      );
      const result = await matchInvoiceById(again.id, s.finance.id);
      expect(result.status).toBe("EXCEPTION");
      expect(result.exceptions.map((e) => e.type)).toContain(service ? "OVER_INVOICED_AMOUNT" : "OVER_INVOICED");
      await expect(approveInvoice(again.id, s.finance.id)).rejects.toMatchObject({ code: "INVALID_STATE" });
    }
  });

  it("the order line shows invoiced quantity and amount net of credit notes, never raised by one", async () => {
    for (const service of [false, true]) {
      await truncateAll();
      const { s, orderId, poLineId, invoice } = await orderInvoice(null, service);
      const invoiced = async () => {
        const [line] = (await getPurchaseOrder(orderId)).lines;
        return [line.quantityInvoiced, line.amountInvoicedMinor];
      };
      // A goods line shows its quantity, a service line its amount.
      const shown = service ? 1 : 0;
      expect((await invoiced())[shown]).toBe(service ? 19_990 : 10);
      // Without amountMinor a service credit bills at quantity times unit price, as in every other reader.
      const note = await credit(s, invoice.id, [{ poLineId, quantity: service ? 1 : 2, unitPriceMinor: service ? 5_000 : 1999 }]);
      await matchInvoiceById(note.id, s.finance.id);
      await approveInvoice(note.id, (await financeTwo()).id);
      expect((await invoiced())[shown]).toBe(service ? 14_990 : 8);
    }
  });

  it("quantityInvoiced of a service line never goes below 0", async () => {
    const { s, orderId, poLineId, invoice } = await orderInvoice(null, true);
    for (let n = 0; n < 2; n++) {
      const note = await credit(s, invoice.id, [{ poLineId, quantity: 1, unitPriceMinor: 5_000 }]);
      await matchInvoiceById(note.id, s.finance.id);
      await approveInvoice(note.id, (await financeTwo()).id);
    }
    const [line] = (await getPurchaseOrder(orderId)).lines;
    expect([line.quantityInvoiced, line.amountInvoicedMinor]).toEqual([1, 9_990]);
  });

  it("an approved credit note lowers spend and raises received-not-invoiced", async () => {
    const { s, poLineId, invoice } = await orderInvoice();
    const notInvoiced = async () => (await accrualsReport({ groupBy: "supplier" })).totals[0]?.receivedNotInvoicedMinor ?? 0;
    const before = await notInvoiced();
    const note = await credit(s, invoice.id, [goods(poLineId, 2)]);
    await matchInvoiceById(note.id, s.finance.id);
    await approveInvoice(note.id, (await financeTwo()).id);

    expect(await spendByGroup({ groupBy: "supplier" })).toMatchObject([{ totalMinor: 15_992, documentCount: 1 }]);
    expect(await spendByGroup({ groupBy: "category" })).toMatchObject([{ totalMinor: 15_992, documentCount: 1 }]);
    expect((await analyticsSummary()).totals).toEqual([{ currency: "EUR", totalMinor: 15_992, invoiceCount: 1 }]);
    expect(await notInvoiced()).toBe(before + 3_998);
  });

  it("a credit note has no payment status and refuses terms and payment", async () => {
    const { s, poLineId, invoice } = await orderInvoice();
    const note = await credit(s, invoice.id, [goods(poLineId, 2)], { issueDate: "2026-01-05" });
    await matchInvoiceById(note.id, s.finance.id);
    await approveInvoice(note.id, (await financeTwo()).id);
    const refused = { code: "INVALID_STATE", message: "A credit note has no payment terms and cannot be paid" };
    await expect(setInvoiceTerms(note.id, { paymentTermsDays: 14 }, s.finance.id)).rejects.toMatchObject(refused);
    await expect(recordInvoicePayment(note.id, "2026-01-01", s.finance.id)).rejects.toMatchObject(refused);
    await expect(revertInvoicePayment(note.id, s.finance.id)).rejects.toMatchObject(refused);

    const list = await listInvoices(parseListQuery("http://x/api/v1/invoices", "invoice"));
    expect(list.find((i) => i.id === note.id)).toMatchObject({
      kind: "CREDIT_NOTE",
      creditedInvoiceId: invoice.id,
      creditedInvoiceNumber: "INV-1",
      paymentStatus: null,
      overdue: false,
      totalMinor: 3_998,
    });
    expect(await getInvoice(note.id)).toMatchObject({
      kind: "CREDIT_NOTE",
      creditedInvoiceNumber: "INV-1",
      paymentStatus: null,
      overdue: false,
      totalMinor: 3_998,
      creditedMinor: null,
      openMinor: null,
    });
    expect(await getInvoice(invoice.id)).toMatchObject({
      kind: "INVOICE",
      creditedInvoiceId: null,
      creditedInvoiceNumber: null,
      paymentStatus: "UNPAID",
      totalMinor: 19_990,
      creditedMinor: 3_998,
      openMinor: 15_992,
    });
  });
});

describe("credit note approval and payment files", () => {
  it("a credit note on a SCHEDULED invoice cannot be approved", async () => {
    const { s, invoice, poLineId } = await orderInvoice();
    await db.update(invoices).set({ paymentStatus: "SCHEDULED" }).where(eq(invoices.id, invoice.id));
    const note = await credit(s, invoice.id, [goods(poLineId, 1)]);
    await matchInvoiceById(note.id, s.finance.id);
    await expect(approveInvoice(note.id, s.finance.id)).rejects.toMatchObject({ code: "INVALID_STATE", message: expect.stringContaining("in a payment file") });
    expect((await db.select().from(invoices).where(eq(invoices.id, note.id)))[0].status).toBe("MATCHED");
    await db.update(invoices).set({ paymentStatus: "UNPAID" }).where(eq(invoices.id, invoice.id));
    expect((await approveInvoice(note.id, (await financeTwo()).id)).status).toBe("APPROVED");
  });

  it("the approval refusal on a scheduled invoice names the release", async () => {
    const { s, invoice, poLineId } = await orderInvoice();
    await db.update(invoices).set({ paymentStatus: "SCHEDULED" }).where(eq(invoices.id, invoice.id));
    const note = await credit(s, invoice.id, [goods(poLineId, 1)]);
    await matchInvoiceById(note.id, s.finance.id);
    await expect(approveInvoice(note.id, s.finance.id)).rejects.toMatchObject({
      code: "INVALID_STATE",
      message: "The credited invoice is in a payment file; cancel the file, release the invoice from a file marked as sent, or record the payment first",
    });
  });
});
