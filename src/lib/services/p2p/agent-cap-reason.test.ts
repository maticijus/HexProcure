import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { and, eq } from "drizzle-orm";
import { db, pool } from "@/lib/db";
import { apiTokens, approvals, auditEvents, users } from "@/lib/db/schema";
import { seedOrg, truncateAll, createRequisitionWithLine } from "@/lib/testing/seed";
import { bearerRequest, idParams } from "@/lib/testing/api";
import { createApiToken, verifyApiToken } from "@/lib/services/api-tokens";
import { POST as submit } from "@/app/api/v1/requisitions/[id]/submit/route";
import { cancelPurchaseOrder } from "./purchase-orders";
import { cancelRequisition } from "./requisition-lifecycle";
import { submitRequisition } from "./requisitions";

beforeEach(async () => {
  await truncateAll();
});
afterAll(async () => {
  await pool.end();
});

const LIMITS = { limitMinor: 10_000, dailyLimitMinor: 15_000, currency: "EUR" };
const SCOPES = ["requisitions:write", "purchase-orders:write"];

async function setup(opts: { limits?: typeof LIMITS | null; scopes?: string[] } = {}) {
  const s = await seedOrg();
  const limits = opts.limits === undefined ? LIMITS : opts.limits;
  const { id: tokenId, plaintext } = await createApiToken({
    name: "bot", userId: s.manager.id, kind: "agent", agentLabel: "Bot", scopes: opts.scopes ?? SCOPES, ...(limits ? { autoApprove: limits } : {}),
  });
  const context = async () => (await verifyApiToken(plaintext))!.token;
  const draft = async (totalMinor: number) => (await createRequisitionWithLine(s.manager.id, s.supplier.id, s.cc.id, 1, totalMinor)).id;
  const run = async (reqId: string) => submitRequisition(reqId, s.manager.id, await context());
  return { s, tokenId, plaintext, draft, run };
}

async function submittedPayload(reqId: string) {
  const [row] = await db.select().from(auditEvents).where(and(eq(auditEvents.entityId, reqId), eq(auditEvents.action, "SUBMITTED")));
  return row.payload as Record<string, unknown>;
}

async function expectReason(t: Awaited<ReturnType<typeof setup>>, reqId: string, reason: string, spentTodayMinor = 0) {
  const result = await t.run(reqId);
  expect(result).toMatchObject({ status: "SUBMITTED", autoApproval: { approved: false, reason } });
  expect((result as { autoApproval: object }).autoApproval).toEqual({ approved: false, reason });
  expect((await submittedPayload(reqId)).autoApproval).toMatchObject({ approved: false, reason, spentTodayMinor });
}

describe("why a submit of an agent token with limits was not auto-approved", () => {
  it("stores the limits beside OVER_ORDER_LIMIT", async () => {
    const t = await setup();
    const id = await t.draft(12_000);
    await expectReason(t, id, "OVER_ORDER_LIMIT");
    expect((await submittedPayload(id)).autoApproval).toEqual({
      approved: false, reason: "OVER_ORDER_LIMIT", limitMinor: 10_000, dailyLimitMinor: 15_000, spentTodayMinor: 0, currency: "EUR",
    });
  });

  it("OVER_DAILY_LIMIT", async () => {
    const t = await setup();
    expect(await t.run(await t.draft(8_000))).toMatchObject({ status: "ORDERED" });
    await expectReason(t, await t.draft(8_000), "OVER_DAILY_LIMIT", 8_000);
  });

  it("CURRENCY_MISMATCH, with the currency of the limits", async () => {
    const t = await setup({ limits: { ...LIMITS, currency: "USD" } });
    const id = await t.draft(100);
    await expectReason(t, id, "CURRENCY_MISMATCH");
    expect((await submittedPayload(id)).autoApproval).toMatchObject({ currency: "USD" });
  });

  it("INVALID_INPUT", async () => {
    const t = await setup();
    await db.update(apiTokens).set({ autoApproveDailyLimitMinor: 1 }).where(eq(apiTokens.id, t.tokenId));
    await expectReason(t, await t.draft(100), "INVALID_INPUT");
  });

  it("NO_ORDER_SCOPE", async () => {
    const t = await setup({ scopes: ["requisitions:write"] });
    await expectReason(t, await t.draft(100), "NO_ORDER_SCOPE");
  });

  it("EARLIER_ROUND", async () => {
    const t = await setup();
    const id = await t.draft(100);
    await db.insert(approvals).values({ requisitionId: id, ruleId: t.s.rules[0].id, approverRole: "MANAGER", sequence: 0, decision: "REJECT" });
    await expectReason(t, id, "EARLIER_ROUND");
  });

  it("OWNER_MAY_NOT_ORDER", async () => {
    const t = await setup();
    await db.update(users).set({ role: "REQUESTER" }).where(eq(users.id, t.s.manager.id));
    await expectReason(t, await t.draft(100), "OWNER_MAY_NOT_ORDER");
  });

  it("BUDGET", async () => {
    const t = await setup({ limits: { limitMinor: 2_000_000, dailyLimitMinor: 2_000_000, currency: "EUR" } });
    await expectReason(t, await t.draft(1_500_000), "BUDGET");
  });

  it("adds nothing for a token without limits, or a person", async () => {
    const t = await setup({ limits: null });
    const id = await t.draft(100);
    expect(await t.run(id)).not.toHaveProperty("autoApproval");
    expect(await submittedPayload(id)).not.toHaveProperty("autoApproval");
    const person = await t.draft(100);
    expect(await submitRequisition(person, t.s.manager.id)).not.toHaveProperty("autoApproval");
  });

  it("is in the answer of the submit route", async () => {
    const t = await setup();
    const id = await t.draft(12_000);
    const res = await submit(bearerRequest(t.plaintext, "POST", undefined, `http://x/api/v1/requisitions/${id}/submit`), idParams(id));
    expect(await res.json()).toMatchObject({ status: "SUBMITTED", autoApproval: { approved: false, reason: "OVER_ORDER_LIMIT" } });
  });
});

describe("the daily limit after a cancel", () => {
  it("still counts a cancelled auto-approved requisition for 24 hours", async () => {
    const t = await setup();
    const first = await t.draft(8_000);
    const ordered = (await t.run(first)) as { purchaseOrderId: string };
    const [admin] = await db.insert(users).values({ name: "Ada", email: "ada@hex.test", role: "ADMIN" }).returning();
    await cancelPurchaseOrder(ordered.purchaseOrderId, admin.id);
    await cancelRequisition(first, admin.id);
    await expectReason(t, await t.draft(8_000), "OVER_DAILY_LIMIT", 8_000);
  });
});
