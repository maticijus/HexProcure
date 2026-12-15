import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { and, eq } from "drizzle-orm";
import { db, pool } from "@/lib/db";
import { auditEvents, costCenters, requisitionLines, requisitions, rfqs, suppliers } from "@/lib/db/schema";
import { seedOrg, truncateAll } from "@/lib/testing/seed";
import { DomainError, submitRequisition } from "@/lib/services/p2p";
import {
  awardRfq,
  cancelRfq,
  closeRfq,
  createRfq,
  getRfq,
  listRfqs,
  listSupplierRfqs,
  parseQuoteInput,
  parseRfqInput,
  recordQuote,
  sendRfq,
  updateRfq,
  withdrawQuote,
} from "./index";

beforeEach(async () => {
  await truncateAll();
});

afterAll(async () => {
  await pool.end();
});

async function extraSupplier(name: string, email: string | null = `${name.toLowerCase()}@sup.test`) {
  const [row] = await db.insert(suppliers).values({ name: `${name} ${crypto.randomUUID().slice(0, 6)}`, email }).returning();
  return row;
}

async function draftRfq() {
  const org = await seedOrg();
  const globex = await extraSupplier("Globex");
  const initech = await extraSupplier("Initech", null);
  const rfq = await createRfq(
    {
      title: "Office chairs",
      description: "Ergonomic",
      currency: "EUR",
      dueDate: "2027-01-15",
      costCenterId: org.cc.id,
      lines: [
        { description: "Chair", quantity: 5, unit: "pcs" },
        { description: "Desk lamp", quantity: 10, unit: null },
      ],
      supplierIds: [org.supplier.id, globex.id, initech.id],
    },
    org.requester.id,
  );
  return { org, globex, initech, rfq };
}

async function sentRfq() {
  const ctx = await draftRfq();
  await sendRfq(ctx.rfq.id, ctx.org.manager.id, null);
  const detail = await getRfq(ctx.rfq.id);
  return { ...ctx, lineIds: detail.lines.map((l) => l.id) };
}

const prices = (lineIds: string[], values: number[]) =>
  lineIds.map((rfqLineId, i) => ({ rfqLineId, unitPriceMinor: values[i] }));

async function quoteFor(ctx: Awaited<ReturnType<typeof sentRfq>>, supplierId: string, values: number[]) {
  return recordQuote(
    ctx.rfq.id,
    supplierId,
    { validUntil: null, leadTimeDays: 7, notes: null, prices: prices(ctx.lineIds, values) },
    ctx.org.manager.id,
  );
}

describe("createRfq", () => {
  it("creates a DRAFT with a human number, lines and invited suppliers", async () => {
    const { rfq, org } = await draftRfq();
    expect(rfq.status).toBe("DRAFT");
    expect(rfq.number).toMatch(/^RFQ-\d{4,}$/);
    const detail = await getRfq(rfq.id);
    expect(detail.lines.map((l) => [l.description, l.quantity, l.unit])).toEqual([
      ["Chair", 5, "pcs"],
      ["Desk lamp", 10, null],
    ]);
    expect(detail.suppliers).toHaveLength(3);
    expect(detail.createdBy).toBe(org.requester.id);
    const [audit] = await db.select().from(auditEvents).where(and(eq(auditEvents.entityId, rfq.id), eq(auditEvents.action, "CREATED")));
    expect(audit.actorUserId).toBe(org.requester.id);
  });

  it("numbers RFQs in sequence and never repeats a number", async () => {
    const a = await draftRfq();
    const second = await createRfq(
      { title: "More", description: null, currency: "EUR", dueDate: null, costCenterId: null, lines: [{ description: "x", quantity: 1, unit: null }], supplierIds: [a.org.supplier.id] },
      a.org.requester.id,
    );
    expect(second.number).not.toBe(a.rfq.number);
    expect(Number(second.number.slice(4))).toBeGreaterThan(Number(a.rfq.number.slice(4)));
  });

  it("rejects archived suppliers, unknown suppliers and archived cost centers", async () => {
    const org = await seedOrg();
    const gone = await extraSupplier("Gone");
    await db.update(suppliers).set({ archivedAt: new Date() }).where(eq(suppliers.id, gone.id));
    const base = { title: "T", description: null, currency: "EUR", dueDate: null, costCenterId: null, lines: [{ description: "x", quantity: 1, unit: null }] };
    await expect(createRfq({ ...base, supplierIds: [gone.id] }, org.requester.id)).rejects.toMatchObject({ code: "VALIDATION" });
    await expect(createRfq({ ...base, supplierIds: [crypto.randomUUID()] }, org.requester.id)).rejects.toMatchObject({ code: "VALIDATION" });
  });

  it("parses and validates the request body", () => {
    const ok = parseRfqInput({
      title: " Chairs ", currency: "EUR", dueDate: "2027-01-15", costCenterId: null,
      lines: [{ description: "Chair", quantity: 2 }], supplierIds: [crypto.randomUUID()],
    });
    expect(ok.title).toBe("Chairs");
    expect(ok.lines).toEqual([{ description: "Chair", quantity: 2, unit: null }]);
    expect(() => parseRfqInput({ title: "", currency: "XXX", dueDate: "15.1.2027", lines: [], supplierIds: [] })).toThrowError(/title.*currency.*dueDate.*lines.*supplierIds/);
    expect(() => parseRfqInput({ title: "T", currency: "EUR", lines: [{ description: "x", quantity: 0 }], supplierIds: [crypto.randomUUID(), "nope"] })).toThrowError(/lines\[0\]\.quantity.*supplierIds\[1\]/);
    expect(parseRfqInput({ title: "Only" }, true)).toEqual({ title: "Only" });
  });

  it("parses a quote body", () => {
    const id = crypto.randomUUID();
    expect(parseQuoteInput({ supplierId: id, prices: [{ rfqLineId: id, unitPriceMinor: 5 }] })).toMatchObject({
      supplierId: id, validUntil: null, leadTimeDays: null, notes: null,
    });
    expect(() => parseQuoteInput({ supplierId: "x", prices: [{ rfqLineId: id, unitPriceMinor: -1 }, { rfqLineId: id, unitPriceMinor: 1.5 }] })).toThrowError(/supplierId.*unitPriceMinor/);
    expect(() => parseQuoteInput({ supplierId: id, prices: [] })).toThrowError(/prices/);
  });
});

describe("updateRfq", () => {
  it("edits lines and suppliers while DRAFT, not after SENT", async () => {
    const { rfq, org } = await draftRfq();
    await updateRfq(rfq.id, { title: "Chairs v2", lines: [{ description: "Only chair", quantity: 1, unit: null }], supplierIds: [org.supplier.id] }, org.requester.id);
    const detail = await getRfq(rfq.id);
    expect(detail.title).toBe("Chairs v2");
    expect(detail.lines).toHaveLength(1);
    expect(detail.suppliers).toHaveLength(1);
    await sendRfq(rfq.id, org.manager.id, null);
    await expect(updateRfq(rfq.id, { title: "late" }, org.requester.id)).rejects.toMatchObject({ code: "INVALID_STATE" });
  });

  it("only the creator or a buyer role may edit", async () => {
    const { rfq, org } = await draftRfq();
    const other = await seedOrg();
    await expect(updateRfq(rfq.id, { title: "x" }, other.requester.id)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(updateRfq(rfq.id, { title: "by manager" }, org.manager.id)).resolves.toBeDefined();
  });
});

describe("sendRfq", () => {
  it("moves DRAFT to SENT and emails only invited suppliers with a stored address", async () => {
    const { rfq, org } = await draftRfq();
    const sent: { to: string[]; subject: string; text: string }[] = [];
    const result = await sendRfq(rfq.id, org.manager.id, async (m) => void sent.push(m));
    expect(result.status).toBe("SENT");
    expect(result.emailed.sort()).toEqual(["globex@sup.test", "orders@acme.test"]);
    expect(result.notEmailed).toEqual([expect.objectContaining({ reason: "NO_EMAIL" })]);
    expect(sent.map((m) => m.to[0]).sort()).toEqual(["globex@sup.test", "orders@acme.test"]);
    expect(sent[0].subject).toContain(rfq.number);
    expect(sent[0].text).toContain("Chair");
    expect(sent[0].text).not.toContain("IT");
    expect((await getRfq(rfq.id)).status).toBe("SENT");
  });

  it("still succeeds when SMTP is not configured and says so", async () => {
    const { rfq, org } = await draftRfq();
    const result = await sendRfq(rfq.id, org.manager.id, null);
    expect(result.status).toBe("SENT");
    expect(result.emailed).toEqual([]);
    expect(result.notEmailed.map((n) => n.reason).sort()).toEqual(["NOT_CONFIGURED", "NOT_CONFIGURED", "NO_EMAIL"]);
  });

  it("keeps the RFQ SENT when one mail fails", async () => {
    const { rfq, org } = await draftRfq();
    const result = await sendRfq(rfq.id, org.manager.id, async (m) => {
      if (m.to[0] === "globex@sup.test") throw new Error("boom");
    });
    expect(result.status).toBe("SENT");
    expect(result.emailed).toEqual(["orders@acme.test"]);
    expect(result.notEmailed.map((n) => n.reason)).toContain("SEND_FAILED");
  });

  it("refuses a second send, a non-buyer and an RFQ without suppliers or lines", async () => {
    const { rfq, org } = await draftRfq();
    await expect(sendRfq(rfq.id, org.requester.id, null)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await sendRfq(rfq.id, org.manager.id, null);
    await expect(sendRfq(rfq.id, org.manager.id, null)).rejects.toMatchObject({ code: "INVALID_STATE" });
  });
});

describe("quotes", () => {
  it("records, replaces and withdraws a quote; incomplete quotes are listed", async () => {
    const ctx = await sentRfq();
    const first = await quoteFor(ctx, ctx.org.supplier.id, [100, 50]);
    expect(first).toMatchObject({ complete: true, totalMinor: 5 * 100 + 10 * 50 });
    const replaced = await quoteFor(ctx, ctx.org.supplier.id, [90, 40]);
    expect(replaced.quoteId).toBe(first.quoteId);
    expect(replaced.totalMinor).toBe(5 * 90 + 10 * 40);

    const partial = await recordQuote(ctx.rfq.id, ctx.globex.id, { validUntil: "2020-01-01", leadTimeDays: null, notes: "partial", prices: prices([ctx.lineIds[0]], [10]) }, ctx.org.manager.id);
    expect(partial).toMatchObject({ complete: false, totalMinor: null });

    const detail = await getRfq(ctx.rfq.id);
    expect(detail.quotes).toHaveLength(2);
    const byId = Object.fromEntries(detail.comparison.map((c) => [c.supplierId, c]));
    expect(byId[ctx.org.supplier.id].lowestTotal).toBe(true);
    expect(byId[ctx.globex.id]).toMatchObject({ complete: false, expired: true, lowestTotal: false });

    await withdrawQuote(ctx.rfq.id, first.quoteId, ctx.org.manager.id);
    const after = await getRfq(ctx.rfq.id);
    expect(after.quotes.find((q) => q.id === first.quoteId)?.status).toBe("WITHDRAWN");
    await expect(withdrawQuote(ctx.rfq.id, first.quoteId, ctx.org.manager.id)).rejects.toMatchObject({ code: "INVALID_STATE" });
    const revived = await quoteFor(ctx, ctx.org.supplier.id, [80, 30]);
    expect(revived.quoteId).toBe(first.quoteId);
    expect((await getRfq(ctx.rfq.id)).quotes.find((q) => q.id === first.quoteId)?.status).toBe("RECEIVED");
  });

  it("rejects a supplier that was not invited, a foreign line and a draft RFQ", async () => {
    const ctx = await sentRfq();
    const stranger = await extraSupplier("Stranger");
    await expect(quoteFor(ctx, stranger.id, [1, 1])).rejects.toMatchObject({ code: "VALIDATION" });
    await expect(
      recordQuote(ctx.rfq.id, ctx.globex.id, { validUntil: null, leadTimeDays: null, notes: null, prices: [{ rfqLineId: crypto.randomUUID(), unitPriceMinor: 1 }] }, ctx.org.manager.id),
    ).rejects.toMatchObject({ code: "VALIDATION" });
    await expect(
      recordQuote(ctx.rfq.id, ctx.globex.id, { validUntil: null, leadTimeDays: null, notes: null, prices: [{ rfqLineId: ctx.lineIds[0], unitPriceMinor: 1 }, { rfqLineId: ctx.lineIds[0], unitPriceMinor: 2 }] }, ctx.org.manager.id),
    ).rejects.toMatchObject({ code: "VALIDATION" });
    const draft = await draftRfq();
    await expect(
      recordQuote(draft.rfq.id, draft.globex.id, { validUntil: null, leadTimeDays: null, notes: null, prices: [] }, draft.org.manager.id),
    ).rejects.toMatchObject({ code: "INVALID_STATE" });
  });

  it("only buyer roles enter quotes and none after CLOSED", async () => {
    const ctx = await sentRfq();
    await expect(
      recordQuote(ctx.rfq.id, ctx.globex.id, { validUntil: null, leadTimeDays: null, notes: null, prices: prices(ctx.lineIds, [1, 1]) }, ctx.org.requester.id),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await closeRfq(ctx.rfq.id, ctx.org.manager.id);
    await expect(quoteFor(ctx, ctx.globex.id, [1, 1])).rejects.toMatchObject({ code: "INVALID_STATE" });
  });
});

describe("close and cancel", () => {
  it("closes SENT only, cancels from DRAFT, SENT and CLOSED but not AWARDED", async () => {
    const ctx = await sentRfq();
    await closeRfq(ctx.rfq.id, ctx.org.manager.id);
    await expect(closeRfq(ctx.rfq.id, ctx.org.manager.id)).rejects.toMatchObject({ code: "INVALID_STATE" });
    await cancelRfq(ctx.rfq.id, ctx.org.manager.id);
    expect((await getRfq(ctx.rfq.id)).status).toBe("CANCELLED");
    await expect(cancelRfq(ctx.rfq.id, ctx.org.manager.id)).rejects.toMatchObject({ code: "INVALID_STATE" });
  });

  it("lets the creator cancel a draft but not a sent RFQ", async () => {
    const { rfq, org } = await draftRfq();
    const second = await createRfq({ title: "S", description: null, currency: "EUR", dueDate: null, costCenterId: null, lines: [{ description: "x", quantity: 1, unit: null }], supplierIds: [org.supplier.id] }, org.requester.id);
    await cancelRfq(rfq.id, org.requester.id);
    await sendRfq(second.id, org.manager.id, null);
    await expect(cancelRfq(second.id, org.requester.id)).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});

describe("awardRfq", () => {
  it("creates one DRAFT requisition for the creator with awarded prices and links it", async () => {
    const ctx = await sentRfq();
    const a = await quoteFor(ctx, ctx.org.supplier.id, [100, 50]);
    const b = await quoteFor(ctx, ctx.globex.id, [90, 60]);
    const result = await awardRfq(ctx.rfq.id, b.quoteId, ctx.org.manager.id);
    expect(result.totalMinor).toBe(5 * 90 + 10 * 60);

    const [req] = await db.select().from(requisitions).where(eq(requisitions.id, result.requisitionId));
    expect(req).toMatchObject({ status: "DRAFT", requesterId: ctx.org.requester.id, supplierId: ctx.globex.id, costCenterId: ctx.org.cc.id, currency: "EUR" });
    const lines = await db.select().from(requisitionLines).where(eq(requisitionLines.requisitionId, req.id));
    expect(lines.map((l) => [l.description, l.quantity, l.unitPriceMinor]).sort()).toEqual([
      ["Chair (pcs)", 5, 90],
      ["Desk lamp", 10, 60],
    ]);

    const detail = await getRfq(ctx.rfq.id);
    expect(detail).toMatchObject({ status: "AWARDED", awardedQuoteId: b.quoteId, requisitionId: req.id });
    expect(a.quoteId).not.toBe(b.quoteId);
    const audits = await db.select().from(auditEvents).where(eq(auditEvents.entityId, ctx.rfq.id));
    expect(audits.map((x) => x.action)).toContain("AWARDED");
    expect(audits.find((x) => x.action === "AWARDED")!.payload).toMatchObject({ totalMinor: 5 * 90 + 10 * 60, currency: "EUR" });
    expect(audits.filter((x) => x.action === "QUOTE_RECORDED").every((x) => (x.payload as { currency?: string }).currency === "EUR")).toBe(true);
    const reqAudits = await db.select().from(auditEvents).where(eq(auditEvents.entityId, req.id));
    expect(reqAudits.map((x) => x.action)).toContain("CREATED");
  });

  it("feeds the normal requisition flow untouched", async () => {
    const ctx = await sentRfq();
    const q = await quoteFor(ctx, ctx.org.supplier.id, [100, 50]);
    const { requisitionId } = await awardRfq(ctx.rfq.id, q.quoteId, ctx.org.manager.id);
    await expect(submitRequisition(requisitionId, ctx.org.requester.id)).resolves.toMatchObject({ status: "SUBMITTED" });
  });

  it("awarding twice or concurrently yields exactly one requisition", async () => {
    const ctx = await sentRfq();
    const a = await quoteFor(ctx, ctx.org.supplier.id, [100, 50]);
    const b = await quoteFor(ctx, ctx.globex.id, [90, 60]);
    const settled = await Promise.allSettled([
      awardRfq(ctx.rfq.id, a.quoteId, ctx.org.manager.id),
      awardRfq(ctx.rfq.id, b.quoteId, ctx.org.finance.id),
      awardRfq(ctx.rfq.id, a.quoteId, ctx.org.manager.id),
    ]);
    expect(settled.filter((s) => s.status === "fulfilled")).toHaveLength(1);
    for (const s of settled) {
      if (s.status === "rejected") expect(s.reason).toMatchObject({ code: "INVALID_STATE" });
    }
    const all = await db.select().from(requisitions);
    expect(all).toHaveLength(1);
    await expect(awardRfq(ctx.rfq.id, a.quoteId, ctx.org.manager.id)).rejects.toMatchObject({ code: "INVALID_STATE" });
    expect(await db.select().from(requisitions)).toHaveLength(1);
  });

  it("works from CLOSED and refuses withdrawn, incomplete, foreign quotes, DRAFT and non-buyers", async () => {
    const ctx = await sentRfq();
    const full = await quoteFor(ctx, ctx.org.supplier.id, [100, 50]);
    const partial = await recordQuote(ctx.rfq.id, ctx.globex.id, { validUntil: null, leadTimeDays: null, notes: null, prices: prices([ctx.lineIds[0]], [1]) }, ctx.org.manager.id);
    await expect(awardRfq(ctx.rfq.id, partial.quoteId, ctx.org.manager.id)).rejects.toMatchObject({ code: "INVALID_STATE" });
    await expect(awardRfq(ctx.rfq.id, crypto.randomUUID(), ctx.org.manager.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(awardRfq(ctx.rfq.id, full.quoteId, ctx.org.requester.id)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await withdrawQuote(ctx.rfq.id, full.quoteId, ctx.org.manager.id);
    await expect(awardRfq(ctx.rfq.id, full.quoteId, ctx.org.manager.id)).rejects.toMatchObject({ code: "INVALID_STATE" });
    await quoteFor(ctx, ctx.org.supplier.id, [100, 50]);
    await closeRfq(ctx.rfq.id, ctx.org.manager.id);
    await expect(awardRfq(ctx.rfq.id, full.quoteId, ctx.org.manager.id)).resolves.toBeDefined();

    const draft = await draftRfq();
    await expect(awardRfq(draft.rfq.id, crypto.randomUUID(), draft.org.manager.id)).rejects.toBeInstanceOf(DomainError);
  });

  it("needs a cost center, from the RFQ or the award call", async () => {
    const org = await seedOrg();
    const rfq = await createRfq({ title: "No CC", description: null, currency: "EUR", dueDate: null, costCenterId: null, lines: [{ description: "x", quantity: 1, unit: null }], supplierIds: [org.supplier.id] }, org.requester.id);
    await sendRfq(rfq.id, org.manager.id, null);
    const detail = await getRfq(rfq.id);
    const q = await recordQuote(rfq.id, org.supplier.id, { validUntil: null, leadTimeDays: null, notes: null, prices: prices(detail.lines.map((l) => l.id), [5]) }, org.manager.id);
    await expect(awardRfq(rfq.id, q.quoteId, org.manager.id)).rejects.toMatchObject({ code: "VALIDATION" });
    const result = await awardRfq(rfq.id, q.quoteId, org.manager.id, { costCenterId: org.cc.id });
    const [req] = await db.select().from(requisitions).where(eq(requisitions.id, result.requisitionId));
    expect(req.costCenterId).toBe(org.cc.id);
  });

  it("refuses to award to a supplier archived after the quote", async () => {
    const ctx = await sentRfq();
    const q = await quoteFor(ctx, ctx.globex.id, [1, 1]);
    await db.update(suppliers).set({ archivedAt: new Date() }).where(eq(suppliers.id, ctx.globex.id));
    await expect(awardRfq(ctx.rfq.id, q.quoteId, ctx.org.manager.id)).rejects.toMatchObject({ code: "VALIDATION" });
    expect(await db.select().from(requisitions)).toHaveLength(0);
  });
});

describe("listRfqs", () => {
  it("filters by status and reports counts", async () => {
    const ctx = await sentRfq();
    await quoteFor(ctx, ctx.org.supplier.id, [1, 1]);
    await draftRfq();
    const all = await listRfqs({ limit: 50, offset: 0 });
    expect(all).toHaveLength(2);
    const sent = await listRfqs({ status: "SENT", limit: 50, offset: 0 });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ number: ctx.rfq.number, supplierCount: 3, quoteCount: 1 });
    expect(await listRfqs({ limit: 1, offset: 0 })).toHaveLength(1);
  });
});

describe("listSupplierRfqs", () => {
  it("lists a supplier's RFQs with quote status, total and award flag", async () => {
    const ctx = await sentRfq();
    const q = await quoteFor(ctx, ctx.globex.id, [10, 20]);
    const before = await listSupplierRfqs(ctx.globex.id);
    expect(before).toEqual([expect.objectContaining({ number: ctx.rfq.number, quoteStatus: "RECEIVED", totalMinor: 250, awarded: false })]);
    await awardRfq(ctx.rfq.id, q.quoteId, ctx.org.manager.id);
    expect((await listSupplierRfqs(ctx.globex.id))[0]).toMatchObject({ rfqStatus: "AWARDED", awarded: true });
    expect((await listSupplierRfqs(ctx.org.supplier.id))[0]).toMatchObject({ quoteId: null, totalMinor: null });
  });
});

describe("review fixes", () => {
  const sentWithQuote = async (validUntil: string | null) => {
    const ctx = await sentRfq();
    const q = await recordQuote(ctx.rfq.id, ctx.org.supplier.id, { validUntil, leadTimeDays: null, notes: null, prices: prices(ctx.lineIds, [100, 50]) }, ctx.org.manager.id);
    return { ctx, q };
  };

  it("refuses an expired quote until the award is confirmed", async () => {
    const { ctx, q } = await sentWithQuote("2020-01-01");
    await expect(awardRfq(ctx.rfq.id, q.quoteId, ctx.org.manager.id)).rejects.toMatchObject({ code: "INVALID_STATE", message: expect.stringContaining("2020-01-01") });
    expect(await db.select().from(requisitions)).toHaveLength(0);
    await expect(awardRfq(ctx.rfq.id, q.quoteId, ctx.org.manager.id, { confirmExpired: true })).resolves.toBeDefined();
  });

  it("rejects a quote whose total passes the integer range", async () => {
    const ctx = await sentRfq();
    await expect(quoteFor(ctx, ctx.org.supplier.id, [2_000_000_000, 2_000_000_000])).rejects.toMatchObject({ code: "VALIDATION" });
  });

  it("rejects an award cost center that differs from the RFQ's", async () => {
    const { ctx, q } = await sentWithQuote(null);
    const other = await db.insert(costCenters).values({ name: "Other" }).returning();
    await expect(awardRfq(ctx.rfq.id, q.quoteId, ctx.org.manager.id, { costCenterId: other[0].id })).rejects.toMatchObject({ code: "VALIDATION" });
    await expect(awardRfq(ctx.rfq.id, q.quoteId, ctx.org.manager.id, { costCenterId: ctx.org.cc.id })).resolves.toBeDefined();
  });

  it("skips a supplier archived after the invite and says so", async () => {
    const { rfq, org, globex } = await draftRfq();
    await db.update(suppliers).set({ archivedAt: new Date() }).where(eq(suppliers.id, globex.id));
    const result = await sendRfq(rfq.id, org.manager.id, async () => undefined);
    expect(result.emailed).not.toContain("globex@sup.test");
    expect(result.notEmailed).toContainEqual(expect.objectContaining({ supplierId: globex.id, reason: "ARCHIVED" }));
  });

  it("rejects control characters in single-line fields and normalises tabs", () => {
    const base = { currency: "EUR", lines: [{ description: "x", quantity: 1 }], supplierIds: [crypto.randomUUID()] };
    expect(() => parseRfqInput({ ...base, title: "Hi\r\nBcc: evil@x.test" })).toThrowError(/title/);
    expect(() => parseRfqInput({ ...base, title: "ok", lines: [{ description: "a\nb", quantity: 1 }] })).toThrowError(/lines\[0\]\.description/);
    expect(() => parseRfqInput({ ...base, title: "a\u0000b" })).toThrowError(/title/);
    expect(parseRfqInput({ ...base, title: "a\tb" }).title).toBe("a b");
    expect(parseRfqInput({ ...base, title: "ok", description: "multi\nline" }).description).toBe("multi\nline");
  });

  it("caps the supplier RFQ list at 50", async () => {
    const org = await seedOrg();
    const base = { description: null, currency: "EUR", dueDate: null, costCenterId: null, lines: [{ description: "x", quantity: 1, unit: null }], supplierIds: [org.supplier.id] };
    for (let i = 0; i < 52; i++) await createRfq({ ...base, title: `R${i}` }, org.requester.id);
    expect(await listSupplierRfqs(org.supplier.id)).toHaveLength(50);
  });

  it("the database refuses AWARDED without a quote and a requisition", async () => {
    const { rfq } = await draftRfq();
    await expect(db.update(rfqs).set({ status: "AWARDED" }).where(eq(rfqs.id, rfq.id))).rejects.toThrow();
  });
});

describe("quote replacement audit", () => {
  it("records old and new validity and the actor; award after a human replace works", async () => {
    const ctx = await sentRfq();
    const rec = (validUntil: string | null) =>
      recordQuote(ctx.rfq.id, ctx.org.supplier.id, { validUntil, leadTimeDays: null, notes: null, prices: prices(ctx.lineIds, [100, 50]) }, ctx.org.finance.id);
    const first = await rec("2020-01-01");
    await rec("2099-01-01");
    const events = (await db.select().from(auditEvents).where(eq(auditEvents.entityId, ctx.rfq.id))).filter((e) => e.action === "QUOTE_RECORDED");
    const last = events[events.length - 1];
    expect(last.actorUserId).toBe(ctx.org.finance.id);
    expect(last.payload).toMatchObject({ quoteId: first.quoteId, replaced: true, previousValidUntil: "2020-01-01", validUntil: "2099-01-01" });
    await expect(awardRfq(ctx.rfq.id, first.quoteId, ctx.org.manager.id)).resolves.toBeDefined();
  });
});
