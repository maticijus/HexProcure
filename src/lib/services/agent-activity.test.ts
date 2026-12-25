import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { sql } from "drizzle-orm";
import { db, pool } from "@/lib/db";
import { agentRefusals, users } from "@/lib/db/schema";
import { seedOrg, truncateAll, createRequisitionWithLine } from "@/lib/testing/seed";
import { createApiToken, verifyApiToken } from "./api-tokens";
import { runWithToken } from "./actor-context";
import { submitRequisition } from "./p2p/requisitions";
import { cancelPurchaseOrder } from "./p2p/purchase-orders";
import { cancelRequisition } from "./p2p/requisition-lifecycle";
import { getAgentActivity } from "./agent-activity";

beforeEach(async () => {
  await truncateAll();
});
afterAll(async () => {
  await pool.end();
});

async function agent(s: Awaited<ReturnType<typeof seedOrg>>) {
  const { id, plaintext } = await createApiToken({
    name: "bot", userId: s.manager.id, kind: "agent", agentLabel: "Bot", scopes: ["requisitions:write", "purchase-orders:write"],
    autoApprove: { limitMinor: 10_000, dailyLimitMinor: 20_000, currency: "EUR" },
  });
  const submit = async () => {
    const req = await createRequisitionWithLine(s.manager.id, s.supplier.id, s.cc.id, 1, 6_000);
    const { token } = (await verifyApiToken(plaintext))!;
    const result = await runWithToken({ id, kind: "agent", label: "Bot" }, () => submitRequisition(req.id, s.manager.id, token));
    return { reqId: req.id, ...(result as { purchaseOrderId: string }) };
  };
  return { id, submit };
}
const refusal = (tokenId: string, n: number) => ({
  tokenId, day: new Date().toISOString().slice(0, 10), method: "GET", route: `/r${n}`, status: 403, code: "SCOPE",
  firstAt: new Date(Date.UTC(2026, 0, 1, 0, 0, n)), lastAt: new Date(Date.UTC(2026, 0, 1, 0, 0, n)),
});
const query = (q = "") => new URLSearchParams(q);
const ADMIN = { id: crypto.randomUUID(), role: "ADMIN" as const };

describe("agent activity", () => {
  it("shows the token with its limits, what was spent and what of that was cancelled", async () => {
    const s = await seedOrg();
    const a = await agent(s);
    const first = await a.submit();
    await a.submit();
    const [admin] = await db.insert(users).values({ name: "Ada", email: "ada@hex.test", role: "ADMIN" }).returning();
    await cancelPurchaseOrder(first.purchaseOrderId, admin.id);
    await cancelRequisition(first.reqId, admin.id);
    const { token } = await getAgentActivity(ADMIN, a.id, query());
    expect(token).toMatchObject({
      id: a.id, label: "Bot", ownerName: "Manager Max", revokedAt: null,
      autoApprove: { limitMinor: 10_000, dailyLimitMinor: 20_000, currency: "EUR", spentLast24hMinor: 12_000, cancelledLast24hMinor: 6_000 },
    });
  });

  it("lists only this token's writes and refusals, pages the writes, and returns the newest 200 refusals", async () => {
    const s = await seedOrg();
    const a = await agent(s);
    const b = await agent(s);
    await a.submit();
    await b.submit();
    await db.insert(agentRefusals).values([...Array.from({ length: 201 }, (_, n) => refusal(a.id, n)), refusal(b.id, 999)]);
    const page = await getAgentActivity(ADMIN, a.id, query("limit=1"));
    expect(page.done.items).toHaveLength(1);
    expect(page.done.nextCursor).toBeTruthy();
    const all = await getAgentActivity(ADMIN, a.id, query("limit=100"));
    expect(all.done.items.every((i) => i.via?.label === "Bot")).toBe(true);
    const next = await getAgentActivity(ADMIN, a.id, query(`limit=1&cursor=${page.done.nextCursor}`));
    expect(next.done.items[0].id).not.toBe(page.done.items[0].id);
    expect(page.refused.items).toHaveLength(200);
    expect(page.refused.items[0].route).toBe("/r200");
    expect(page.refused.items.at(-1)!.route).toBe("/r1");
    // the filter comes from the path, never from the query string
    expect((await getAgentActivity(ADMIN, a.id, query(`tokenId=${b.id}&limit=100`))).done.items).toEqual(all.done.items);
  });

  it("gives the owner of two tokens only the rows of the one asked for", async () => {
    const s = await seedOrg();
    const a = await agent(s);
    const b = await agent(s);
    const first = await a.submit();
    const second = await b.submit();
    await db.insert(agentRefusals).values([refusal(a.id, 1), refusal(b.id, 2)]);
    const owner = { id: s.manager.id, role: s.manager.role };
    const seen = async (id: string) => {
      const { done, refused } = await getAgentActivity(owner, id, query("limit=100"));
      return { entities: done.items.map((i) => i.entityId), routes: refused.items.map((r) => r.route) };
    };
    const one = await seen(a.id);
    const two = await seen(b.id);
    expect(one.entities).toContain(first.reqId);
    expect(one.entities).not.toContain(second.reqId);
    expect(two.entities).not.toContain(first.reqId);
    expect(one.routes).toEqual(["/r1"]);
    expect(two.routes).toEqual(["/r2"]);
  });

  it("answers the same for the id in upper case", async () => {
    const s = await seedOrg();
    const a = await agent(s);
    await a.submit();
    await db.insert(agentRefusals).values(refusal(a.id, 1));
    const lower = await getAgentActivity(ADMIN, a.id, query());
    expect(lower.done.items.length).toBeGreaterThan(0);
    expect(await getAgentActivity(ADMIN, a.id.toUpperCase(), query())).toEqual(lower);
  });

  it("shows a refusal of 90 days ago and leaves out one of 91 days ago, as the cleanup does", async () => {
    const s = await seedOrg();
    const a = await agent(s);
    const daysAgo = (n: number) => sql`(now() at time zone 'utc')::date - ${n}::int`;
    await db.insert(agentRefusals).values([
      { ...refusal(a.id, 90), day: daysAgo(90) },
      { ...refusal(a.id, 91), day: daysAgo(91) },
    ]);
    const { refused } = await getAgentActivity(ADMIN, a.id, query());
    expect(refused.items.map((r) => r.route)).toEqual(["/r90"]);
  });

  it("is not found for another signed-in person", async () => {
    const s = await seedOrg();
    const a = await agent(s);
    await expect(getAgentActivity({ id: s.finance.id, role: "FINANCE" }, a.id, query())).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});
