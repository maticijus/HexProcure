import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { eq, sql } from "drizzle-orm";
import { db, pool } from "@/lib/db";
import { users, approvals, auditEvents, budgetReservations, budgets, purchaseOrders, requisitions } from "@/lib/db/schema";
import { seedOrg, createRequisitionWithLine, truncateAll } from "@/lib/testing/seed";
import { bearerRequest } from "@/lib/testing/api";
import { createApiToken, verifyApiToken, type TokenContext } from "@/lib/services/api-tokens";
import { decideApproval, submitRequisition } from "@/lib/services/p2p";
import { createPurchaseOrderInTx } from "@/lib/services/p2p/purchase-orders";
import { POST as createReq } from "@/app/api/v1/requisitions/route";

beforeEach(async () => {
  await truncateAll();
});

type Org = Awaited<ReturnType<typeof seedOrg>>;

async function agent(s: Org, over: { scopes?: string[]; currency?: string; limit?: number; daily?: number } = {}) {
  const { plaintext } = await createApiToken({
    name: "bot", userId: s.manager.id, kind: "agent", agentLabel: "Buyer Bot",
    scopes: over.scopes ?? ["requisitions:write", "purchase-orders:write"],
    autoApprove: { limitMinor: over.limit ?? 10_000, dailyLimitMinor: over.daily ?? 15_000, currency: over.currency ?? "EUR" },
  });
  const token: TokenContext = (await verifyApiToken(plaintext))!.token;
  return { token, plaintext };
}

const reqOf = (s: Org, totalMinor: number) => createRequisitionWithLine(s.manager.id, s.supplier.id, s.cc.id, 1, totalMinor);
const submit = (s: Org, id: string, token: TokenContext | null) => submitRequisition(id, s.manager.id, token);

describe("agent auto-approval", () => {
  it("approves under the limit, orders it, reserves budget and audits the decision", async () => {
    const s = await seedOrg();
    const { token } = await agent(s);
    const r = await reqOf(s, 5_000);

    const result = await submit(s, r.id, token);
    expect(result).toMatchObject({ status: "ORDERED", autoApproved: true, totalMinor: 5_000 });

    const [row] = await db.select().from(requisitions).where(eq(requisitions.id, r.id));
    expect(row).toMatchObject({ status: "ORDERED", autoApprovedTokenId: token.id, autoApprovedTotalMinor: 5_000 });
    const pos = await db.select().from(purchaseOrders).where(eq(purchaseOrders.requisitionId, r.id));
    expect(pos).toHaveLength(1);
    expect(await db.select().from(budgetReservations)).toMatchObject([{ amountMinor: 5_000, purchaseOrderId: pos[0].id }]);
    const steps = await db.select().from(approvals).where(eq(approvals.requisitionId, r.id));
    expect(steps.length).toBeGreaterThan(0);
    for (const a of steps) expect(a).toMatchObject({ decision: "APPROVE", decidedByUserId: null });

    const [ev] = await db.select().from(auditEvents).where(eq(auditEvents.action, "REQUISITION_AUTO_APPROVED"));
    expect(ev.entityId).toBe(r.id);
    expect(ev.payload).toMatchObject({
      totalMinor: 5_000, limitMinor: 10_000, dailyLimitMinor: 15_000, spentTodayMinor: 0, currency: "EUR",
      token: { id: token.id, kind: "agent", label: "Buyer Bot" },
    });
  });

  it("over the per-order limit the normal approval rules apply unchanged", async () => {
    const s = await seedOrg();
    const { token } = await agent(s);
    const r = await reqOf(s, 12_000);
    expect(await submit(s, r.id, token)).toMatchObject({ status: "SUBMITTED", steps: 1 });
    expect(await db.select().from(purchaseOrders)).toHaveLength(0);
    const [a] = await db.select().from(approvals);
    expect(a).toMatchObject({ approverRole: "MANAGER", decision: null });
  });

  it("a requisition in another currency than the token's is never auto-approved", async () => {
    const s = await seedOrg();
    const { token } = await agent(s, { currency: "CZK" });
    const r = await reqOf(s, 5_000);
    expect((await submit(s, r.id, token)).status).toBe("SUBMITTED");
  });

  it("a token without purchase-orders:write is never auto-approved", async () => {
    const s = await seedOrg();
    const { token } = await agent(s, { scopes: ["requisitions:write"] });
    expect((await submit(s, (await reqOf(s, 5_000)).id, token)).status).toBe("SUBMITTED");
  });

  it("a human and a user token are unaffected", async () => {
    const s = await seedOrg();
    expect((await submit(s, (await reqOf(s, 100)).id, null)).status).toBe("SUBMITTED");
    const { plaintext } = await createApiToken({ name: "u", userId: s.manager.id, scopes: ["requisitions:write"] });
    const t = (await verifyApiToken(plaintext))!.token;
    expect((await submit(s, (await reqOf(s, 100)).id, t)).status).toBe("SUBMITTED");
  });

  it("a budget failure blocks auto-approval and leaves the requisition for a human", async () => {
    const s = await seedOrg();
    await db.update(budgets).set({ budgetedMinor: 1_000 }).where(eq(budgets.id, s.budget.id));
    const { token } = await agent(s);
    const r = await reqOf(s, 5_000);
    expect((await submit(s, r.id, token)).status).toBe("SUBMITTED");
    expect(await db.select().from(purchaseOrders)).toHaveLength(0);
    expect(await db.select().from(auditEvents).where(eq(auditEvents.action, "REQUISITION_AUTO_APPROVED"))).toHaveLength(0);
  });

  it("enforces the daily cap across sequential submits", async () => {
    const s = await seedOrg();
    const { token } = await agent(s);
    expect((await submit(s, (await reqOf(s, 9_000)).id, token)).status).toBe("ORDERED");
    expect((await submit(s, (await reqOf(s, 9_000)).id, token)).status).toBe("SUBMITTED");
    expect((await submit(s, (await reqOf(s, 6_000)).id, token)).status).toBe("ORDERED");
  });

  it("enforces the daily cap when submits race", async () => {
    const s = await seedOrg();
    const { token } = await agent(s, { limit: 10_000, daily: 15_000 });
    const ids = await Promise.all(Array.from({ length: 6 }, async () => (await reqOf(s, 6_000)).id));
    const results = await Promise.all(ids.map((id) => submit(s, id, token)));
    expect(results.filter((r) => r.status === "ORDERED")).toHaveLength(2);
    expect(results.filter((r) => r.status === "SUBMITTED")).toHaveLength(4);
    const spent = (await db.select().from(requisitions)).reduce((n, r) => n + (r.autoApprovedTotalMinor ?? 0), 0);
    expect(spent).toBe(12_000);
  });

  it("two racing submits of the same requisition order it once", async () => {
    const s = await seedOrg();
    const { token } = await agent(s);
    const r = await reqOf(s, 5_000);
    const settled = await Promise.allSettled([submit(s, r.id, token), submit(s, r.id, token)]);
    expect(settled.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    expect(await db.select().from(purchaseOrders)).toHaveLength(1);
  });
});

describe("submit races and decision guards", () => {
  it("a human submit racing an agent submit of the same requisition leaves one consistent outcome", async () => {
    for (let round = 0; round < 6; round++) {
      await truncateAll();
      const s = await seedOrg();
      const { token } = await agent(s);
      const r = await reqOf(s, 5_000);
      const settled = await Promise.allSettled([submit(s, r.id, null), submit(s, r.id, token)]);
      expect(settled.filter((x) => x.status === "fulfilled")).toHaveLength(1);
      const [row] = await db.select().from(requisitions).where(eq(requisitions.id, r.id));
      const steps = await db.select().from(approvals).where(eq(approvals.requisitionId, r.id));
      if (row.status === "ORDERED") expect(steps.every((a) => a.decision === "APPROVE")).toBe(true);
      else expect(steps.every((a) => a.decision === null)).toBe(true);
      expect(await db.select().from(purchaseOrders)).toHaveLength(row.status === "ORDERED" ? 1 : 0);
    }
  }, 60_000);

  it("an approval cannot be decided once its requisition left SUBMITTED", async () => {
    const s = await seedOrg();
    const r = await reqOf(s, 5_000);
    await submit(s, r.id, null);
    const [step] = await db.select().from(approvals);
    await db.update(requisitions).set({ status: "ORDERED" }).where(eq(requisitions.id, r.id));
    await expect(decideApproval(step.id, s.manager.id, "approve")).rejects.toMatchObject({ code: "INVALID_STATE" });
    await expect(decideApproval(step.id, s.manager.id, "reject")).rejects.toMatchObject({ code: "INVALID_STATE" });
    const [after] = await db.select().from(requisitions).where(eq(requisitions.id, r.id));
    expect(after.status).toBe("ORDERED");
  }, 60_000);
});

describe("auto-approval clock", () => {
  it("stamps auto_approved_at with the database clock", async () => {
    const s = await seedOrg();
    const { token } = await agent(s);
    const r = await reqOf(s, 5_000);
    await submit(s, r.id, token);
    const [{ diff }] = (await db.execute(
      sql`SELECT abs(extract(epoch FROM (now() - auto_approved_at))) AS diff FROM requisitions WHERE id = ${r.id}`,
    )).rows as { diff: number }[];
    expect(Number(diff)).toBeLessThan(5);
  });
});

describe("owner role", () => {
  it("an owner demoted after minting falls back to normal approval and no PO is created", async () => {
    const s = await seedOrg();
    const { token } = await agent(s);
    await db.update(users).set({ role: "REQUESTER" }).where(eq(users.id, s.manager.id));
    const r = await reqOf(s, 5_000);
    expect((await submit(s, r.id, token)).status).toBe("SUBMITTED");
    expect(await db.select().from(purchaseOrders)).toHaveLength(0);
  });

  it("createPurchaseOrderInTx itself refuses an actor without order rights", async () => {
    const s = await seedOrg();
    const r = await reqOf(s, 5_000);
    await db.update(requisitions).set({ status: "APPROVED" }).where(eq(requisitions.id, r.id));
    await expect(db.transaction((tx) => createPurchaseOrderInTx(tx, r.id, s.requester.id))).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await db.select().from(purchaseOrders)).toHaveLength(0);
  });
});

describe("audit attribution", () => {
  it("records token id, kind and label on every write a token makes", async () => {
    const s = await seedOrg();
    const { token, plaintext } = await agent(s);
    const res = await createReq(bearerRequest(plaintext, "POST", {
      supplierId: s.supplier.id, costCenterId: s.cc.id, lines: [{ description: "x", quantity: 1, unitPriceMinor: 100 }],
    }, "http://x/api/v1/requisitions"));
    expect(res.status).toBe(201);
    const [ev] = await db.select().from(auditEvents).where(eq(auditEvents.action, "CREATED"));
    expect(ev.payload).toMatchObject({ lineCount: 1, token: { id: token.id, kind: "agent", label: "Buyer Bot" } });
  });
});

afterAll(async () => {
  await pool.end();
});
