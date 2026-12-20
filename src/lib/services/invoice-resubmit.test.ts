import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { and, asc, eq, sql } from "drizzle-orm";
import pg from "pg";
import { db, pool } from "@/lib/db";
import { approvals, auditEvents, budgetReservations, integrationEvents, invoiceApprovals, invoiceLines, invoices, users } from "@/lib/db/schema";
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
import { rejectInvoice } from "@/lib/services/p2p/invoice-reject";
import { resubmitInvoice } from "@/lib/services/p2p/invoice-resubmit";
import { voidCreditNote } from "@/lib/services/p2p/credit-notes";

beforeEach(truncateAll);
afterAll(() => pool.end());

type Org = Awaited<ReturnType<typeof seedOrg>>;

/** 10 000 needs one MANAGER step, 50 000 a MANAGER step then a FINANCE step, 80 000 one FINANCE step. */
const ONE_STEP = 10_000;
const TWO_STEPS = 50_000;
const FINANCE_STEP = 80_000;

const noOrder = (s: Org, unitPriceMinor: number, number = "NP-1") => ({
  supplierId: s.supplier.id,
  number,
  currency: "EUR",
  issueDate: `${s.yearMonth}-15`,
  lines: [{ description: "Consulting", quantity: 1, unitPriceMinor, costCenterId: s.cc.id }],
});

const user = async (role: "MANAGER" | "FINANCE" | "ADMIN") =>
  (await db.insert(users).values({ name: role, email: `${role}-${crypto.randomUUID()}@hex.test`, role }).returning())[0];
const stored = async (id: string) => (await db.select().from(invoices).where(eq(invoices.id, id)))[0];
const steps = (id: string) => db.select().from(invoiceApprovals).where(eq(invoiceApprovals.invoiceId, id)).orderBy(asc(invoiceApprovals.sequence));

/** Entered by fiona, step one approved by the manager, rejected by a second finance user. */
async function rejectedTwoStep() {
  const s = await seedOrg();
  const inv = await createInvoice(noOrder(s, TWO_STEPS), s.finance.id);
  await approveInvoice(inv.id, s.manager.id);
  const other = await user("FINANCE");
  await rejectInvoice(inv.id, { reason: "wrong cost center" }, other.id);
  return { s, inv, other };
}

/** 10 received at 1999, entered by fiona and matched; `body` makes the create body of an invoice on that order. */
async function matchedOrderInvoice() {
  const s = await seedOrg();
  const req = await createRequisitionWithLine(s.requester.id, s.supplier.id, s.cc.id, 10, 1999);
  await submitRequisition(req.id, s.requester.id);
  const [approval] = await db.select().from(approvals);
  await decideApproval(approval.id, s.manager.id, "approve");
  const po = await createPurchaseOrder(req.id, s.manager.id);
  const [poLine] = (await db.execute(sql`SELECT id FROM po_lines WHERE purchase_order_id = ${po.purchaseOrderId}`)).rows as { id: string }[];
  await addReceipt(po.purchaseOrderId, [{ poLineId: poLine.id, quantityReceived: 10 }], s.requester.id);
  const body = (number: string, quantity = 10) => ({
    supplierId: s.supplier.id,
    purchaseOrderId: po.purchaseOrderId,
    number,
    lines: [{ poLineId: poLine.id, quantity, unitPriceMinor: 1999 }],
  });
  const inv = await createInvoice(body("INV-1"), s.finance.id);
  await matchInvoiceById(inv.id, s.finance.id);
  const admin = await user("ADMIN");
  return { s, inv, body, admin, poLineId: poLine.id };
}

async function rejectedOrderInvoice() {
  const o = await matchedOrderInvoice();
  await rejectInvoice(o.inv.id, { reason: "wrong quantity" }, o.admin.id);
  return o;
}

describe("resubmit of a rejected invoice", () => {
  it("a resubmit of an invoice without an order starts a new round from step one", async () => {
    const { s, inv } = await rejectedTwoStep();
    expect((await steps(inv.id)).map((r) => r.decidedAt !== null)).toEqual([true, false]);
    const result = await resubmitInvoice(inv.id, noOrder(s, TWO_STEPS, "NP-2"), s.finance.id);
    expect(result).toMatchObject({ status: "MATCHED" });
    expect(await stored(inv.id)).toMatchObject({
      status: "MATCHED",
      number: "NP-2",
      closedAt: null,
      closedByUserId: null,
      closeReason: null,
      createdByUserId: s.finance.id,
    });
    const round = await steps(inv.id);
    expect(round.map((r) => [r.sequence, r.approverRole, r.decidedAt, r.decidedByUserId])).toEqual([
      [0, "MANAGER", null, null],
      [1, "FINANCE", null, null],
    ]);
  });

  it("the person who decided a step of the old round can decide the same step of the new round", async () => {
    const { s, inv } = await rejectedTwoStep();
    await resubmitInvoice(inv.id, noOrder(s, TWO_STEPS, "NP-2"), s.finance.id);
    expect(await approveInvoice(inv.id, s.manager.id)).toEqual({ status: "MATCHED", pendingSteps: 1 });
  });

  it("the person who entered it still cannot approve it after a resubmit", async () => {
    const s = await seedOrg();
    const other = await user("FINANCE");
    const inv = await createInvoice(noOrder(s, FINANCE_STEP), s.finance.id);
    await rejectInvoice(inv.id, { reason: "wrong price" }, other.id);
    await resubmitInvoice(inv.id, noOrder(s, FINANCE_STEP, "NP-2"), s.finance.id);
    await expect(approveInvoice(inv.id, s.finance.id)).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: expect.stringContaining("The person who entered an invoice cannot approve it"),
    });
    expect(await approveInvoice(inv.id, other.id)).toEqual({ status: "APPROVED" });
  });

  it("a resubmit of an order invoice returns it to PENDING and it matches again", async () => {
    const { s, inv, body } = await rejectedOrderInvoice();
    expect(await resubmitInvoice(inv.id, body("INV-1B", 8), s.finance.id)).toMatchObject({ status: "PENDING" });
    expect(await stored(inv.id)).toMatchObject({ status: "PENDING", number: "INV-1B", closedAt: null, closeReason: null });
    expect((await db.select().from(invoiceLines).where(eq(invoiceLines.invoiceId, inv.id))).map((l) => l.quantity)).toEqual([8]);
    expect((await matchInvoiceById(inv.id, s.finance.id)).status).toBe("MATCHED");
  });

  it("the old round is in the audit row", async () => {
    const { s, inv, other } = await rejectedTwoStep();
    await resubmitInvoice(inv.id, noOrder(s, TWO_STEPS, "NP-2"), s.finance.id);
    const [event] = await db.select().from(auditEvents).where(and(eq(auditEvents.entityId, inv.id), eq(auditEvents.action, "RESUBMITTED")));
    expect(event.actorUserId).toBe(s.finance.id);
    expect(event.payload).toMatchObject({
      from: "REJECTED",
      to: "MATCHED",
      previousRound: {
        rejectedBy: other.id,
        reason: "wrong cost center",
        steps: [
          { role: "MANAGER", decidedById: s.manager.id },
          { role: "FINANCE", decidedById: null },
        ],
      },
    });
    expect((event.payload as { previousRound: { rejectedAt: string } }).previousRound.rejectedAt).toEqual(expect.any(String));
  });

  it("a resubmit takes no budget", async () => {
    const { s, inv } = await rejectedTwoStep();
    const before = await db.select().from(integrationEvents);
    await resubmitInvoice(inv.id, noOrder(s, TWO_STEPS, "NP-2"), s.finance.id);
    expect(await db.select().from(budgetReservations).where(eq(budgetReservations.invoiceId, inv.id))).toHaveLength(0);
    expect(await db.select().from(integrationEvents)).toHaveLength(before.length);
  });

  it("a resubmit is refused when another open invoice took the number", async () => {
    const { s, inv } = await rejectedTwoStep();
    await createInvoice(noOrder(s, ONE_STEP, "NP-1"), s.finance.id);
    await expect(resubmitInvoice(inv.id, noOrder(s, TWO_STEPS, "NP-1"), s.finance.id)).rejects.toMatchObject({
      code: "INVALID_STATE",
      message: "Another open document of this supplier has this number",
    });
    expect((await stored(inv.id)).status).toBe("REJECTED");
  });

  it("a resubmit cannot change the supplier or the order", async () => {
    const { s, inv } = await rejectedTwoStep();
    const [other] = await db.execute(sql`INSERT INTO suppliers(name) VALUES ('Other GmbH') RETURNING id`).then((r) => r.rows as { id: string }[]);
    await expect(resubmitInvoice(inv.id, { ...noOrder(s, TWO_STEPS, "NP-2"), supplierId: other.id }, s.finance.id)).rejects.toMatchObject({ code: "VALIDATION" });
    await expect(resubmitInvoice(inv.id, { ...noOrder(s, TWO_STEPS, "NP-2"), currency: "USD" }, s.finance.id)).rejects.toMatchObject({ code: "VALIDATION" });
    await truncateAll();
    const o = await rejectedOrderInvoice();
    await expect(resubmitInvoice(o.inv.id, { ...o.body("INV-1B"), purchaseOrderId: crypto.randomUUID() }, o.s.finance.id)).rejects.toMatchObject({ code: "VALIDATION" });
    expect((await stored(o.inv.id)).status).toBe("REJECTED");
  });

  it("a rejected credit note and a voided one cannot be resubmitted", async () => {
    const s = await seedOrg();
    const base = await createInvoice(noOrder(s, ONE_STEP, "BASE-1"), s.finance.id);
    const closed = (status: "REJECTED" | "VOIDED", number: string, kind: "INVOICE" | "CREDIT_NOTE") =>
      db
        .insert(invoices)
        .values({
          kind,
          creditedInvoiceId: kind === "CREDIT_NOTE" ? base.id : null,
          supplierId: s.supplier.id,
          currency: "EUR",
          number,
          status,
          closedAt: new Date(),
          closedByUserId: s.manager.id,
          closeReason: "test",
          createdByUserId: s.finance.id,
        })
        .returning()
        .then((r) => r[0]);
    for (const row of [await closed("REJECTED", "CN-1", "CREDIT_NOTE"), await closed("VOIDED", "V-1", "INVOICE"), await closed("VOIDED", "CN-2", "CREDIT_NOTE")]) {
      await expect(resubmitInvoice(row.id, noOrder(s, ONE_STEP, `${row.number}-X`), s.finance.id)).rejects.toMatchObject({ code: "INVALID_STATE" });
      expect((await stored(row.id)).status).toBe(row.status);
    }
  });

  it("is refused for another person and for an open invoice", async () => {
    const { s, inv, other } = await rejectedTwoStep();
    await expect(resubmitInvoice(inv.id, noOrder(s, TWO_STEPS, "NP-2"), other.id)).rejects.toMatchObject({ code: "FORBIDDEN" });
    const open = await createInvoice(noOrder(s, ONE_STEP, "OPEN-1"), s.finance.id);
    await expect(resubmitInvoice(open.id, noOrder(s, ONE_STEP, "OPEN-2"), s.finance.id)).rejects.toMatchObject({ code: "INVALID_STATE" });
    await expect(resubmitInvoice(crypto.randomUUID(), noOrder(s, ONE_STEP, "X"), s.finance.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("two resubmits started together: exactly one wins", async () => {
    const { s, inv } = await rejectedTwoStep();
    const results = await Promise.allSettled([
      resubmitInvoice(inv.id, noOrder(s, TWO_STEPS, "NP-A"), s.finance.id),
      resubmitInvoice(inv.id, noOrder(s, TWO_STEPS, "NP-B"), s.finance.id),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const lost = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
    expect(lost.reason).toMatchObject({ code: "INVALID_STATE" });
    expect(await steps(inv.id)).toHaveLength(2);
  });
});

const waiting = async () =>
  (
    await db.execute(sql`
      SELECT count(*)::int AS n FROM pg_locks l JOIN pg_stat_activity a ON a.pid = l.pid
      WHERE NOT l.granted AND a.datname = current_database()`)
  ).rows[0].n as number;

/** "ok", a DomainError code, or the Postgres code (40P01 is a deadlock, a 500 on the route). */
const outcome = (r: PromiseSettledResult<unknown>) => {
  if (r.status === "fulfilled") return "ok";
  const e = r.reason as { code?: string; cause?: { code?: string }; message?: string };
  return e.code ?? e.cause?.code ?? String(e.message);
};

/** A third session holds the credited invoice. The credit note action takes the note and waits on the credited
 *  invoice, the resubmit starts while it waits, then the holder lets go: the order the reviewers used for 40P01. */
async function raceWithNoteAction(creditedId: string, noteAction: () => Promise<unknown>, resubmit: () => Promise<unknown>) {
  const holder = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await holder.connect();
  try {
    await holder.query("BEGIN");
    await holder.query("SELECT id FROM invoices WHERE id = $1 FOR UPDATE", [creditedId]);
    let actionDone = false;
    let resubmitDone = false;
    const action = noteAction().finally(() => (actionDone = true));
    while (!actionDone && (await waiting()) < 1);
    const resubmitted = resubmit().finally(() => (resubmitDone = true));
    const settled = Promise.allSettled([action, resubmitted]);
    while (!resubmitDone && (await waiting()) < 2);
    await holder.query("COMMIT");
    return (await settled).map(outcome);
  } finally {
    await holder.end();
  }
}

/** An approved order invoice (entered by fiona, approved by an admin) and a maker of one-unit credit notes on it. */
async function approvedWithNotes() {
  const o = await matchedOrderInvoice();
  await approveInvoice(o.inv.id, o.admin.id);
  expect((await stored(o.inv.id)).status).toBe("APPROVED");
  const note = () =>
    createInvoice(
      {
        kind: "CREDIT_NOTE",
        creditedInvoiceId: o.inv.id,
        supplierId: o.s.supplier.id,
        number: `CN-${crypto.randomUUID()}`,
        lines: [{ poLineId: o.poLineId, quantity: 1, unitPriceMinor: 1999 }],
      },
      o.s.finance.id,
    );
  return { ...o, note };
}

describe("resubmit beside a credit note action: lock order", () => {
  it("a resubmit of an approved order invoice and the match of its credit note started together never deadlock, 20 times", async () => {
    const { s, admin, inv, body, note } = await approvedWithNotes();
    for (let round = 0; round < 20; round++) {
      const n = await note();
      const outcomes = await raceWithNoteAction(
        inv.id,
        () => matchInvoiceById(n.id, s.finance.id),
        () => resubmitInvoice(inv.id, body(`INV-R${round}`), s.finance.id),
      );
      expect(outcomes).toEqual(["ok", "INVALID_STATE"]);
      expect((await stored(n.id)).status).toBe("MATCHED");
      // Frees the credited quantity for the next round.
      await rejectInvoice(n.id, { reason: "next round" }, admin.id);
    }
    expect((await stored(inv.id)).status).toBe("APPROVED");
  }, 120_000);

  it("a resubmit of an approved order invoice and the void of its credit note started together never deadlock, 20 times", async () => {
    const { s, admin, inv, body, note } = await approvedWithNotes();
    for (let round = 0; round < 20; round++) {
      const n = await note();
      await matchInvoiceById(n.id, s.finance.id);
      await approveInvoice(n.id, admin.id);
      const outcomes = await raceWithNoteAction(
        inv.id,
        () => voidCreditNote(n.id, { reason: "entered twice" }, s.finance.id),
        () => resubmitInvoice(inv.id, body(`INV-R${round}`), s.finance.id),
      );
      expect(outcomes).toEqual(["ok", "INVALID_STATE"]);
      expect((await stored(n.id)).status).toBe("VOIDED");
    }
    expect((await stored(inv.id)).status).toBe("APPROVED");
  }, 180_000);
});
