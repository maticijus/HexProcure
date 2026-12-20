import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import pg from "pg";
import { db, pool } from "@/lib/db";
import { approvals, auditEvents, budgetReservations, integrationEvents, invoices, users } from "@/lib/db/schema";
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
import { DomainError } from "@/lib/services/p2p/shared";
import { getPurchaseOrder } from "@/lib/services/reads";
import { accrualsReport } from "@/lib/services/accruals";

beforeEach(truncateAll);
afterAll(() => pool.end());

const user = async (role: "MANAGER" | "FINANCE" | "ADMIN" | "REQUESTER") =>
  (await db.insert(users).values({ name: role, email: `${role}-${crypto.randomUUID()}@hex.test`, role }).returning())[0];
const stored = async (id: string) => (await db.select().from(invoices).where(eq(invoices.id, id)))[0];

/** 10 received at 1999. Invoices are entered by FINANCE, so a reject or approve by another user follows the person rule. */
async function orderWith() {
  const s = await seedOrg();
  const req = await createRequisitionWithLine(s.requester.id, s.supplier.id, s.cc.id, 10, 1999);
  await submitRequisition(req.id, s.requester.id);
  const [approval] = await db.select().from(approvals);
  await decideApproval(approval.id, s.manager.id, "approve");
  const po = await createPurchaseOrder(req.id, s.manager.id);
  const [poLine] = (await db.execute(sql`SELECT id FROM po_lines WHERE purchase_order_id = ${po.purchaseOrderId}`)).rows as { id: string }[];
  await addReceipt(po.purchaseOrderId, [{ poLineId: poLine.id, quantityReceived: 10 }], s.requester.id);
  const enter = (number: string, quantity = 10) =>
    createInvoice(
      { supplierId: s.supplier.id, purchaseOrderId: po.purchaseOrderId, number, lines: [{ poLineId: poLine.id, quantity, unitPriceMinor: 1999 }] },
      s.finance.id,
    );
  return { s, orderId: po.purchaseOrderId, poLineId: poLine.id, enter };
}
const line = async (orderId: string) => (await getPurchaseOrder(orderId)).lines[0];

describe("rejecting an invoice with a purchase order", () => {
  it("an order invoice is rejected with a reason and stays in the audit log", async () => {
    const { s, enter } = await orderWith();
    const inv = await enter("INV-1");
    await matchInvoiceById(inv.id, s.finance.id);
    const admin = await user("ADMIN");
    expect(await rejectInvoice(inv.id, { reason: "  wrong price " }, admin.id)).toEqual({ status: "REJECTED" });
    expect(await stored(inv.id)).toMatchObject({ status: "REJECTED", closedByUserId: admin.id, closeReason: "wrong price" });
    const [event] = await db.select().from(auditEvents).where(and(eq(auditEvents.entityId, inv.id), eq(auditEvents.action, "REJECTED")));
    expect(event.payload).toMatchObject({ from: "MATCHED", to: "REJECTED", reason: "wrong price" });
    expect(await db.select().from(budgetReservations).where(eq(budgetReservations.invoiceId, inv.id))).toHaveLength(0);
    const events = await db.select().from(integrationEvents);
    expect(events.filter((e) => JSON.stringify(e.payload).includes(inv.id))).toHaveLength(0);
  });

  it("is refused for MANAGER and REQUESTER before the state is looked at, FINANCE rejects from PENDING and EXCEPTION", async () => {
    const { s, enter } = await orderWith();
    const pending = await enter("INV-P");
    await expect(rejectInvoice(pending.id, { reason: "no" }, s.manager.id)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(rejectInvoice(pending.id, { reason: "no" }, s.requester.id)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await rejectInvoice(pending.id, { reason: "pending one" }, s.finance.id);
    expect((await stored(pending.id)).status).toBe("REJECTED");
    await expect(rejectInvoice(pending.id, { reason: "again" }, s.finance.id)).rejects.toMatchObject({ code: "INVALID_STATE" });
    await expect(rejectInvoice(pending.id, { reason: "again" }, s.requester.id)).rejects.toMatchObject({ code: "FORBIDDEN" });
    const over = await enter("INV-X", 11);
    await matchInvoiceById(over.id, s.finance.id);
    expect((await stored(over.id)).status).toBe("EXCEPTION");
    await rejectInvoice(over.id, { reason: "over" }, s.finance.id);
    expect((await stored(over.id)).status).toBe("REJECTED");
  });

  it("a REQUESTER gets FORBIDDEN on an unknown id, as on a known one", async () => {
    const { s, enter } = await orderWith();
    const inv = await enter("INV-1");
    await expect(rejectInvoice(crypto.randomUUID(), { reason: "no" }, s.requester.id)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(rejectInvoice(inv.id, { reason: "no" }, s.requester.id)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(rejectInvoice(crypto.randomUUID(), { reason: "no" }, s.finance.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("invoiced quantity of the order line is back after a reject", async () => {
    const { s, orderId, enter } = await orderWith();
    const inv = await enter("INV-1");
    await matchInvoiceById(inv.id, s.finance.id);
    expect((await line(orderId)).quantityInvoiced).toBe(10);
    await rejectInvoice(inv.id, { reason: "wrong price" }, (await user("ADMIN")).id);
    expect((await line(orderId)).quantityInvoiced).toBe(0);
  });

  it("accruals do not count a rejected order invoice", async () => {
    const { s, enter } = await orderWith();
    const inv = await enter("INV-1");
    await matchInvoiceById(inv.id, s.finance.id);
    const before = (await accrualsReport({ groupBy: "supplier" })).totals[0]?.receivedNotInvoicedMinor ?? 0;
    await rejectInvoice(inv.id, { reason: "wrong price" }, (await user("ADMIN")).id);
    const after = (await accrualsReport({ groupBy: "supplier" })).totals[0]?.receivedNotInvoicedMinor ?? 0;
    expect(before).toBe(0);
    expect(after).toBe(19_990);
  });

  it("a second invoice for the full quantity matches after the first is rejected", async () => {
    const { s, enter } = await orderWith();
    const first = await enter("INV-1");
    await matchInvoiceById(first.id, s.finance.id);
    const second = await enter("INV-2");
    await matchInvoiceById(second.id, s.finance.id);
    expect((await stored(second.id)).status).toBe("EXCEPTION");
    await rejectInvoice(first.id, { reason: "entered twice" }, (await user("ADMIN")).id);
    await matchInvoiceById(second.id, s.finance.id);
    expect((await stored(second.id)).status).toBe("MATCHED");
  });

  it("reject and match of a sibling invoice started together leave the caps right", async () => {
    const { s, orderId, enter } = await orderWith();
    const first = await enter("INV-1");
    await matchInvoiceById(first.id, s.finance.id);
    const second = await enter("INV-2");
    const admin = await user("ADMIN");
    const [rejected, matched] = await Promise.allSettled([
      rejectInvoice(first.id, { reason: "entered twice" }, admin.id),
      matchInvoiceById(second.id, s.finance.id),
    ]);
    expect(rejected.status).toBe("fulfilled");
    expect(matched.status).toBe("fulfilled");
    expect((await stored(first.id)).status).toBe("REJECTED");
    expect((await line(orderId)).quantityInvoiced).toBeLessThanOrEqual(10);
    // whichever ran first, a later match sees the committed reject
    await matchInvoiceById(second.id, s.finance.id);
    expect((await stored(second.id)).status).toBe("MATCHED");
    expect((await line(orderId)).quantityInvoiced).toBe(10);
  });

  it("reject and approve of one order invoice started together: exactly one wins", async () => {
    const { s, enter } = await orderWith();
    const inv = await enter("INV-1");
    await matchInvoiceById(inv.id, s.finance.id);
    const admin = await user("ADMIN");
    const results = await Promise.allSettled([
      rejectInvoice(inv.id, { reason: "wrong price" }, admin.id),
      approveInvoice(inv.id, admin.id),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const status = (await stored(inv.id)).status;
    expect(["REJECTED", "APPROVED"]).toContain(status);
    expect(results[status === "REJECTED" ? 0 : 1].status).toBe("fulfilled");
    expect(results[status === "REJECTED" ? 1 : 0]).toMatchObject({ status: "rejected", reason: { code: "INVALID_STATE" } });
  });

  it("a database error in the role check is not answered as FORBIDDEN", async () => {
    await seedOrg();
    // An actor id that is not a UUID makes the role query itself fail in Postgres.
    const error = await rejectInvoice(crypto.randomUUID(), { reason: "no" }, "not-a-uuid").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(DomainError);
  });
});

const waiting = async () =>
  (
    await db.execute(sql`
      SELECT count(*)::int AS n FROM pg_locks l JOIN pg_stat_activity a ON a.pid = l.pid
      WHERE NOT l.granted AND a.datname = current_database()`)
  ).rows[0].n as number;

/** "ok", a DomainError code, or the Postgres code (40P01 is a deadlock). */
const outcome = (r: PromiseSettledResult<unknown>) => {
  if (r.status === "fulfilled") return "ok";
  const e = r.reason as { code?: string; cause?: { code?: string }; message?: string };
  return e.code ?? e.cause?.code ?? String(e.message);
};

/** A third session holds the credited invoice, as a sibling note match or a terms change would. The match of the note
 *  takes the note and waits on the credited invoice, the reject starts while it waits, then the holder lets go. */
async function raceWithNoteMatch(creditedId: string, noteId: string, financeId: string, reject: () => Promise<unknown>) {
  const holder = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await holder.connect();
  try {
    await holder.query("BEGIN");
    await holder.query("SELECT id FROM invoices WHERE id = $1 FOR UPDATE", [creditedId]);
    let matchDone = false;
    let rejectDone = false;
    const match = matchInvoiceById(noteId, financeId).finally(() => (matchDone = true));
    while (!matchDone && (await waiting()) < 1);
    const rejected = reject().finally(() => (rejectDone = true));
    // Settled at once, so a refusal before the holder lets go is not an unhandled rejection.
    const settled = Promise.allSettled([match, rejected]);
    while (!rejectDone && (await waiting()) < 2);
    await holder.query("COMMIT");
    return (await settled).map(outcome);
  } finally {
    await holder.end();
  }
}

/** An approved order invoice (entered by FINANCE, approved by ADMIN) and a maker of one-unit credit notes on it. */
async function approvedWithNotes() {
  const { s, poLineId, enter } = await orderWith();
  const inv = await enter("INV-1");
  await matchInvoiceById(inv.id, s.finance.id);
  const admin = await user("ADMIN");
  await approveInvoice(inv.id, admin.id);
  expect((await stored(inv.id)).status).toBe("APPROVED");
  const note = () =>
    createInvoice(
      {
        kind: "CREDIT_NOTE",
        creditedInvoiceId: inv.id,
        supplierId: s.supplier.id,
        number: `CN-${crypto.randomUUID()}`,
        lines: [{ poLineId, quantity: 1, unitPriceMinor: 1999 }],
      },
      s.finance.id,
    );
  return { s, admin, inv, note };
}

describe("reject beside a credit note match: lock order", () => {
  it("reject of a credit note and the match of that note started together never deadlock, 20 times", async () => {
    const { s, admin, inv, note } = await approvedWithNotes();
    for (let round = 0; round < 20; round++) {
      const n = await note();
      const outcomes = await raceWithNoteMatch(inv.id, n.id, s.finance.id, () => rejectInvoice(n.id, { reason: "duplicate" }, admin.id));
      expect(outcomes).toEqual(["ok", "ok"]);
      expect((await stored(n.id)).status).toBe("REJECTED");
    }
  }, 120_000);

  it("reject of the approved credited invoice and the match of its note started together never deadlock, 20 times", async () => {
    const { s, admin, inv, note } = await approvedWithNotes();
    for (let round = 0; round < 20; round++) {
      const n = await note();
      const outcomes = await raceWithNoteMatch(inv.id, n.id, s.finance.id, () => rejectInvoice(inv.id, { reason: "late" }, admin.id));
      expect(outcomes).toEqual(["ok", "INVALID_STATE"]);
      expect((await stored(n.id)).status).toBe("MATCHED");
      // Frees the credited quantity for the next round.
      await rejectInvoice(n.id, { reason: "next round" }, admin.id);
    }
    expect((await stored(inv.id)).status).toBe("APPROVED");
  }, 120_000);

  it("a REQUESTER reject beside a FINANCE match of the note does not break the match", async () => {
    const { s, inv, note } = await approvedWithNotes();
    const n = await note();
    const outcomes = await raceWithNoteMatch(inv.id, n.id, s.finance.id, () => rejectInvoice(n.id, { reason: "no" }, s.requester.id));
    expect(outcomes).toEqual(["ok", "FORBIDDEN"]);
    expect((await stored(n.id)).status).toBe("MATCHED");
    const onCredited = await raceWithNoteMatch(inv.id, (await note()).id, s.finance.id, () =>
      rejectInvoice(inv.id, { reason: "no" }, s.requester.id),
    );
    expect(onCredited).toEqual(["ok", "FORBIDDEN"]);
  }, 60_000);
});
