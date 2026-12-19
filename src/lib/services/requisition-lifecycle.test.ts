import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { and, eq } from "drizzle-orm";
import { db, pool } from "@/lib/db";
import { approvalRules, approvals, auditEvents, purchaseOrders, requisitionLines, requisitions, users } from "@/lib/db/schema";
import { seedOrg, createRequisitionWithLine, truncateAll } from "@/lib/testing/seed";
import { createApiToken, verifyApiToken } from "@/lib/services/api-tokens";
import { decideApproval, submitRequisition, cancelPurchaseOrder, createPurchaseOrder } from "@/lib/services/p2p";
import { cancelRequisition, editRequisition, withdrawRequisition } from "@/lib/services/p2p/requisition-lifecycle";
import { runWithToken } from "@/lib/services/actor-context";
import { getRequisition } from "@/lib/services/reads";
import { getRequestStatus } from "@/lib/services/request-status";
import type { RequisitionInput } from "@/lib/api/requisition-input";

beforeEach(async () => {
  await truncateAll();
});
afterAll(async () => {
  await pool.end();
});

async function setup() {
  const s = await seedOrg();
  const [admin] = await db.insert(users).values({ name: "Admin Ada", email: `ada-${crypto.randomUUID()}@hex.test`, role: "ADMIN" }).returning();
  const draft = (unit = 5_000) => createRequisitionWithLine(s.requester.id, s.supplier.id, s.cc.id, 1, unit);
  const submitted = async (unit = 5_000) => {
    const r = await draft(unit);
    await submitRequisition(r.id, s.requester.id);
    return r;
  };
  const input = (over: Partial<RequisitionInput> = {}): RequisitionInput => ({
    supplierId: s.supplier.id,
    costCenterId: s.cc.id,
    currency: "EUR",
    clientReference: null,
    lines: [{ description: "Replacement", quantity: 3, unitPriceMinor: 700, kind: "GOODS", categoryId: null }],
    ...over,
  });
  return { s, admin, draft, submitted, input };
}

const rows = (id: string) => db.select().from(approvals).where(eq(approvals.requisitionId, id));
const live = async (id: string) => (await rows(id)).filter((a) => a.supersededAt === null);
const statusOf = async (id: string) => (await db.select().from(requisitions).where(eq(requisitions.id, id)))[0].status;
const decide = (approvalId: string, userId: string, d: "approve" | "reject" = "approve") => decideApproval(approvalId, userId, d);
const code = async (p: Promise<unknown>) => p.then(() => "OK", (e) => (e as { code?: string }).code ?? String(e));

describe("withdraw", () => {
  it("the requester withdraws a submitted requisition and it is a draft again", async () => {
    const { submitted, s } = await setup();
    const r = await submitted();
    await withdrawRequisition(r.id, s.requester.id);
    expect(await statusOf(r.id)).toBe("DRAFT");
    expect((await live(r.id)).length).toBe(0);
  });

  it("only the requester withdraws", async () => {
    const { submitted, s, admin } = await setup();
    const r = await submitted();
    expect(await code(withdrawRequisition(r.id, s.manager.id))).toBe("FORBIDDEN");
    expect(await code(withdrawRequisition(r.id, admin.id))).toBe("FORBIDDEN");
    expect(await statusOf(r.id)).toBe("SUBMITTED");
  });

  it("a withdrawn round stays in the history and no longer shows in the approver inbox", async () => {
    const { submitted, s } = await setup();
    const r = await submitted();
    await withdrawRequisition(r.id, s.requester.id);
    const all = await rows(r.id);
    expect(all.length).toBeGreaterThan(0);
    expect(all.every((a) => a.supersededAt !== null && a.decision === null)).toBe(true);
    const detail = await getRequisition(r.id);
    expect(detail.approvals.length).toBe(all.length);
    expect(detail.approvals.every((a: { supersededAt: unknown }) => a.supersededAt !== null)).toBe(true);
    const { db: d } = await import("@/lib/db");
    const inbox = await d.execute((await import("drizzle-orm")).sql`SELECT a.id FROM approvals a WHERE a.decision IS NULL AND a.superseded_at IS NULL`);
    expect(inbox.rows).toEqual([]);
  });

  it("a decision on an approval of an earlier round is refused", async () => {
    const { submitted, s } = await setup();
    const r = await submitted();
    const [old] = await rows(r.id);
    await withdrawRequisition(r.id, s.requester.id);
    await submitRequisition(r.id, s.requester.id);
    await expect(decide(old.id, s.manager.id)).rejects.toMatchObject({ code: "INVALID_STATE", message: "This approval belongs to an earlier round" });
  });

  it("a resubmit starts a new round from step one", async () => {
    const { submitted, s } = await setup();
    const r = await submitted();
    await withdrawRequisition(r.id, s.requester.id);
    await submitRequisition(r.id, s.requester.id);
    const l = await live(r.id);
    expect(l.map((a) => a.sequence)).toEqual([0]);
    expect(l[0].decision).toBeNull();
    expect((await rows(r.id)).length).toBe(2);
    expect(await statusOf(r.id)).toBe("SUBMITTED");
  });

  it("an old APPROVE does not count for the new round", async () => {
    const { s, draft, admin } = await setup();
    await db.insert(approvalRules).values({ sequence: 3, minMinor: 50_000, maxMinor: null, approverRole: "MANAGER", currency: "EUR" });
    const r = await draft(60_000);
    await submitRequisition(r.id, s.requester.id);
    const first = (await live(r.id)).sort((a, b) => a.sequence - b.sequence);
    expect(first.length).toBe(2);
    await decide(first[0].id, admin.id);
    await withdrawRequisition(r.id, s.requester.id);
    await submitRequisition(r.id, s.requester.id);
    const second = (await live(r.id)).sort((a, b) => a.sequence - b.sequence);
    await decide(second[0].id, admin.id);
    expect(await statusOf(r.id)).toBe("SUBMITTED");
    await decide(second[1].id, admin.id);
    expect(await statusOf(r.id)).toBe("APPROVED");
  });

  it("a withdraw is refused outside SUBMITTED", async () => {
    const { draft, s } = await setup();
    const r = await draft();
    expect(await code(withdrawRequisition(r.id, s.requester.id))).toBe("INVALID_STATE");
  });

  it("withdraw and the last approval started together: exactly one wins", async () => {
    const { s, submitted } = await setup();
    for (let i = 0; i < 20; i++) {
      const r = await submitted();
      const [step] = await live(r.id);
      const results = await Promise.allSettled([withdrawRequisition(r.id, s.requester.id), decide(step.id, s.manager.id)]);
      expect(results.filter((x) => x.status === "fulfilled").length, `round ${i}`).toBe(1);
      const status = await statusOf(r.id);
      const l = await live(r.id);
      if (status === "APPROVED") {
        expect(l.length).toBeGreaterThan(0);
        expect(l.every((a) => a.decision === "APPROVE")).toBe(true);
      } else {
        expect(status).toBe("DRAFT");
        expect(l.length).toBe(0);
      }
    }
  });
});

describe("edit", () => {
  it("the requester edits a rejected requisition and it returns to DRAFT", async () => {
    const { submitted, s, input } = await setup();
    const r = await submitted();
    const [step] = await live(r.id);
    await decide(step.id, s.manager.id, "reject");
    expect(await statusOf(r.id)).toBe("REJECTED");
    await editRequisition(r.id, input(), s.requester.id);
    expect(await statusOf(r.id)).toBe("DRAFT");
    expect((await live(r.id)).length).toBe(0);
    expect((await rows(r.id)).length).toBe(1);
  });

  it("an edit replaces the lines and keeps the requester", async () => {
    const { draft, s, input } = await setup();
    const r = await draft();
    await editRequisition(r.id, input({ clientReference: "ref-9" }), s.requester.id);
    const lines = await db.select().from(requisitionLines).where(eq(requisitionLines.requisitionId, r.id));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ description: "Replacement", quantity: 3, unitPriceMinor: 700 });
    expect((await db.select().from(requisitions).where(eq(requisitions.id, r.id)))[0]).toMatchObject({
      requesterId: s.requester.id, status: "DRAFT", clientReference: "ref-9",
    });
  });

  it("an edit of a submitted, approved or ordered requisition is refused", async () => {
    const { submitted, s, input } = await setup();
    const r = await submitted();
    expect(await code(editRequisition(r.id, input(), s.requester.id))).toBe("INVALID_STATE");
    await decide((await live(r.id))[0].id, s.manager.id);
    expect(await statusOf(r.id)).toBe("APPROVED");
    expect(await code(editRequisition(r.id, input(), s.requester.id))).toBe("INVALID_STATE");
    await createPurchaseOrder(r.id, s.manager.id);
    expect(await code(editRequisition(r.id, input(), s.requester.id))).toBe("INVALID_STATE");
  });

  it("only the requester edits", async () => {
    const { draft, s, admin, input } = await setup();
    const r = await draft();
    expect(await code(editRequisition(r.id, input(), admin.id))).toBe("FORBIDDEN");
    expect(await code(editRequisition(r.id, input(), s.manager.id))).toBe("FORBIDDEN");
  });
});

describe("cancel", () => {
  it("the requester cancels a draft", async () => {
    const { draft, s } = await setup();
    const r = await draft();
    await cancelRequisition(r.id, s.requester.id);
    expect(await statusOf(r.id)).toBe("CANCELLED");
  });

  it("only an ADMIN cancels a requisition in the approval flow", async () => {
    const { submitted, s, admin } = await setup();
    const r = await submitted();
    expect(await code(cancelRequisition(r.id, s.requester.id))).toBe("FORBIDDEN");
    expect(await code(cancelRequisition(r.id, s.manager.id))).toBe("FORBIDDEN");
    await cancelRequisition(r.id, admin.id);
    expect(await statusOf(r.id)).toBe("CANCELLED");
    expect((await live(r.id)).length).toBe(0);
    expect((await rows(r.id)).length).toBeGreaterThan(0);
  });

  it("an ADMIN cancels an approved requisition without an order", async () => {
    const { submitted, s, admin } = await setup();
    const r = await submitted();
    await decide((await live(r.id))[0].id, s.manager.id);
    await cancelRequisition(r.id, admin.id);
    expect(await statusOf(r.id)).toBe("CANCELLED");
  });

  it("a cancel is refused while a live purchase order exists", async () => {
    const { submitted, s, admin } = await setup();
    const r = await submitted();
    await decide((await live(r.id))[0].id, s.manager.id);
    await createPurchaseOrder(r.id, s.manager.id);
    await expect(cancelRequisition(r.id, admin.id)).rejects.toMatchObject({ code: "INVALID_STATE", message: "Cancel the purchase order first" });
  });

  it("a cancel is allowed after the purchase order was cancelled", async () => {
    const { submitted, s, admin } = await setup();
    const r = await submitted();
    await decide((await live(r.id))[0].id, s.manager.id);
    const po = await createPurchaseOrder(r.id, s.manager.id);
    await cancelPurchaseOrder(po.purchaseOrderId, s.manager.id);
    await cancelRequisition(r.id, admin.id);
    expect(await statusOf(r.id)).toBe("CANCELLED");
  });

  it("a cancelled requisition cannot be submitted, edited, ordered or cancelled again", async () => {
    const { draft, s, admin, input } = await setup();
    const r = await draft();
    await cancelRequisition(r.id, admin.id);
    expect(await code(submitRequisition(r.id, s.requester.id))).toBe("INVALID_STATE");
    expect(await code(editRequisition(r.id, input(), s.requester.id))).toBe("INVALID_STATE");
    expect(await code(createPurchaseOrder(r.id, s.manager.id))).toBe("INVALID_STATE");
    expect(await code(cancelRequisition(r.id, admin.id))).toBe("INVALID_STATE");
    expect(await code(withdrawRequisition(r.id, s.requester.id))).toBe("INVALID_STATE");
  });

  it("cancel and create order started together: exactly one wins", async () => {
    const { s, admin, submitted } = await setup();
    for (let i = 0; i < 10; i++) {
      const r = await submitted();
      await decide((await live(r.id))[0].id, s.manager.id);
      const results = await Promise.allSettled([cancelRequisition(r.id, admin.id), createPurchaseOrder(r.id, s.manager.id)]);
      expect(results.filter((x) => x.status === "fulfilled").length, `round ${i}`).toBe(1);
      const pos = await db.select().from(purchaseOrders).where(and(eq(purchaseOrders.requisitionId, r.id)));
      const status = await statusOf(r.id);
      expect(status === "CANCELLED" ? pos.length : pos.length === 1 && status === "ORDERED" ? 0 : -1).toBe(0);
    }
  });

  it("the next action of a cancelled requisition is CANCELLED", async () => {
    const { draft, s } = await setup();
    const r = await draft();
    await cancelRequisition(r.id, s.requester.id);
    const status = await getRequestStatus(r.id, { purchaseOrders: true, invoices: true, budgetAmounts: true });
    expect(status).toMatchObject({ status: "CANCELLED", nextAction: "CANCELLED", pendingApproval: null });
  });
});

describe("audit and agents", () => {
  it("each transition is audited with actor, old state and new state", async () => {
    const { submitted, s, admin, input } = await setup();
    const r = await submitted();
    await withdrawRequisition(r.id, s.requester.id);
    await editRequisition(r.id, input(), s.requester.id);
    await cancelRequisition(r.id, admin.id);
    const ev = async (action: string) =>
      (await db.select().from(auditEvents).where(and(eq(auditEvents.entityId, r.id), eq(auditEvents.action, action))))[0];
    expect(await ev("WITHDRAWN")).toMatchObject({ actorUserId: s.requester.id, payload: { from: "SUBMITTED", to: "DRAFT" } });
    expect(await ev("EDITED")).toMatchObject({ actorUserId: s.requester.id, payload: { from: "DRAFT", to: "DRAFT", lineCount: 1 } });
    expect(await ev("CANCELLED")).toMatchObject({ actorUserId: admin.id, payload: { from: "DRAFT", to: "CANCELLED" } });
  });

  it("an agent token resubmit of a withdrawn requisition is not auto-approved", async () => {
    const { s } = await setup();
    const { plaintext } = await createApiToken({
      name: "bot", userId: s.manager.id, kind: "agent", agentLabel: "Buyer Bot",
      scopes: ["requisitions:write", "purchase-orders:write"],
      autoApprove: { limitMinor: 10_000, dailyLimitMinor: 50_000, currency: "EUR" },
    });
    const token = (await verifyApiToken(plaintext))!.token;
    const r = await createRequisitionWithLine(s.manager.id, s.supplier.id, s.cc.id, 1, 5_000);
    await submitRequisition(r.id, s.manager.id);
    await runWithToken(null, () => withdrawRequisition(r.id, s.manager.id));
    const again = await submitRequisition(r.id, s.manager.id, token);
    expect(again).toMatchObject({ status: "SUBMITTED" });
    expect("autoApproved" in again).toBe(false);
    expect(await statusOf(r.id)).toBe("SUBMITTED");
  });
});
