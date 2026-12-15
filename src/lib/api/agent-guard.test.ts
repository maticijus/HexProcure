import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { db, pool } from "@/lib/db";
import { apiTokens, auditEvents, users } from "@/lib/db/schema";
import { sql } from "drizzle-orm";
import { seedOrg, truncateAll, createRequisitionWithLine } from "@/lib/testing/seed";
import { apiRequest, bearerRequest, idParams, sessionCookie } from "@/lib/testing/api";
import { createApiToken } from "@/lib/services/api-tokens";
import { legacyToken } from "@/lib/testing/tokens";
import { GET as listReqs, POST as createReq } from "@/app/api/v1/requisitions/route";
import { POST as orderReq } from "@/app/api/v1/requisitions/[id]/order/route";
import { GET as listTokens, POST as mintToken } from "@/app/api/v1/auth/tokens/route";
import { POST as approveInvoice } from "@/app/api/v1/invoices/[id]/approve/route";
import { POST as sendPo } from "@/app/api/v1/purchase-orders/[id]/send/route";
import { POST as dispatchJob } from "@/app/api/v1/integrations/dispatch/route";
import { POST as runTemplates } from "@/app/api/v1/order-templates/run/route";
import { POST as decide } from "@/app/api/v1/approvals/[id]/decide/route";

const url = (p: string) => `http://x/api/v1${p}`;

beforeEach(async () => {
  await truncateAll();
});

async function agentToken(userId: string, scopes: string[]) {
  return (await createApiToken({ name: "bot", userId, kind: "agent", agentLabel: "Bot", scopes })).plaintext;
}

describe("scope guard", () => {
  it("a legacy token keeps the access it had, including unmapped admin routes", async () => {
    const s = await seedOrg();
    const [admin] = await db.insert(users).values({ name: "A", email: "a@hex.test", role: "ADMIN" }).returning();
    const { plaintext } = await legacyToken(admin.id);
    expect((await listReqs(bearerRequest(plaintext, "GET", undefined, url("/requisitions")))).status).toBe(200);
    expect((await listTokens(bearerRequest(plaintext, "GET", undefined, url("/auth/tokens")))).status).toBe(200);
    expect(s.manager.id).toBeTruthy();
  });

  it("a token without the scope gets 403, with the scope it passes", async () => {
    const s = await seedOrg();
    const t = await agentToken(s.manager.id, ["requisitions:read"]);
    expect((await listReqs(bearerRequest(t, "GET", undefined, url("/requisitions")))).status).toBe(200);
    const res = await createReq(bearerRequest(t, "POST", {}, url("/requisitions")));
    expect(res.status).toBe(403);
    expect((await res.json()).error.message).toContain("requisitions:write");
  });

  it("an agent token never reaches unmapped routes, whatever its scopes", async () => {
    const s = await seedOrg();
    const [admin] = await db.insert(users).values({ name: "A", email: "a2@hex.test", role: "ADMIN" }).returning();
    const t = await agentToken(admin.id, ["requisitions:read", "requisitions:write", "master-data:write", "invoices:write"]);
    expect((await listTokens(bearerRequest(t, "GET", undefined, url("/auth/tokens")))).status).toBe(403);
    expect((await mintToken(bearerRequest(t, "POST", { name: "x" }, url("/auth/tokens")))).status).toBe(403);
    const res = await decide(bearerRequest(t, "POST", { decision: "approve" }, url("/approvals/x/decide")), idParams(s.rules[0].id));
    expect(res.status).toBe(403);
    const inv = await approveInvoice(bearerRequest(t, "POST", {}, url("/invoices/x/approve")), idParams(s.rules[0].id));
    expect(inv.status).toBe(403);
  });

  it("a scope never grants more than the owner's role", async () => {
    const s = await seedOrg();
    const req = await createRequisitionWithLine(s.requester.id, s.supplier.id, s.cc.id, 1, 1000);
    await db.execute(sql`UPDATE requisitions SET status = 'APPROVED' WHERE id = ${req.id}`);
    const t = await agentToken(s.requester.id, ["purchase-orders:write"]);
    const res = await orderReq(bearerRequest(t, "POST", {}, url(`/requisitions/${req.id}/order`)), idParams(req.id));
    expect(res.status).toBe(403);
    const ok = await agentToken(s.manager.id, ["purchase-orders:write"]);
    expect((await orderReq(bearerRequest(ok, "POST", {}, url(`/requisitions/${req.id}/order`)), idParams(req.id))).status).toBe(201);
  });

  it("any Authorization header makes it a token request: a malformed one is 401 even with a valid admin cookie", async () => {
    await seedOrg();
    const cookie = await sessionCookie("ADMIN");
    for (const authorization of ["Bearer", "Basic abc", "Bearer notatoken", "hxp_abc", "Bearer  "]) {
      const res = await listReqs(new Request(url("/requisitions"), { headers: { authorization, cookie } }));
      expect(res.status, authorization).toBe(401);
    }
  });

  it("an unknown or revoked hxp_ token is refused and never falls back to the cookie", async () => {
    const s = await seedOrg();
    const cookie = await sessionCookie("ADMIN");
    const bogus = new Request(url("/requisitions"), { headers: { authorization: "Bearer hxp_bogus", cookie } });
    expect((await listReqs(bogus)).status).toBe(403);
    const t = await agentToken(s.manager.id, ["requisitions:read"]);
    await db.update(apiTokens).set({ revokedAt: new Date() });
    const revoked = new Request(url("/requisitions"), { headers: { authorization: `Bearer ${t}`, cookie } });
    expect((await listReqs(revoked)).status).toBe(403);
  });

  it("the scheme is case-insensitive and the token stays scoped even with an admin cookie", async () => {
    const s = await seedOrg();
    const cookie = await sessionCookie("ADMIN");
    const t = await agentToken(s.manager.id, ["requisitions:read"]);
    const get = new Request(url("/requisitions"), { headers: { authorization: `bearer ${t}`, cookie } });
    expect((await listReqs(get)).status).toBe(200);
    const post = new Request(url("/requisitions"), { method: "POST", body: "{}", headers: { authorization: `BEARER ${t}`, cookie } });
    expect((await createReq(post)).status).toBe(403);
  });

  it("session requests are unaffected", async () => {
    await seedOrg();
    const cookie = await sessionCookie("REQUESTER");
    expect((await listReqs(apiRequest(cookie, "GET", undefined, url("/requisitions")))).status).toBe(200);
  });
});

describe("jobs:run", () => {
  it("lets a cron token run the two job routes and nothing else", async () => {
    await seedOrg();
    const cookie = await sessionCookie("ADMIN");
    const [admin] = await db.select().from(users).where(sql`${users.role} = 'ADMIN'`);
    const minted = await mintToken(apiRequest(cookie, "POST", { name: "cron", scopes: ["jobs:run"] }, url("/auth/tokens")));
    expect(minted.status).toBe(201);
    const { plaintext } = await createApiToken({ name: "cron2", userId: admin.id, scopes: ["jobs:run"] });
    expect((await dispatchJob(bearerRequest(plaintext, "POST", undefined, url("/integrations/dispatch")))).status).toBe(200);
    expect((await runTemplates(bearerRequest(plaintext, "POST", undefined, url("/order-templates/run")))).status).toBe(200);
    expect((await listReqs(bearerRequest(plaintext, "GET", undefined, url("/requisitions")))).status).toBe(403);
    expect((await listTokens(bearerRequest(plaintext, "GET", undefined, url("/auth/tokens")))).status).toBe(403);
  });

  it("an agent token cannot be minted with it", async () => {
    await seedOrg();
    const cookie = await sessionCookie("ADMIN");
    const res = await mintToken(apiRequest(cookie, "POST", { name: "b", kind: "agent", agentLabel: "B", scopes: ["jobs:run"] }, url("/auth/tokens")));
    expect(res.status).toBe(400);
  });
});

describe("sending purchase orders", () => {
  it("a token request cannot choose the recipient", async () => {
    const s = await seedOrg();
    const t = await agentToken(s.manager.id, ["purchase-orders:write"]);
    const res = await sendPo(bearerRequest(t, "POST", { to: "attacker@evil.test" }, url("/purchase-orders/00000000-0000-0000-0000-000000000000/send")), idParams("00000000-0000-0000-0000-000000000000"));
    expect(res.status).toBe(400);
    expect((await res.json()).error.message).toMatch(/recipient/i);
  });
});

describe("minting agent tokens", () => {
  it("refuses ownerUserId on a non-agent token, so no one can mint a legacy token for another user", async () => {
    const s = await seedOrg();
    const cookie = await sessionCookie("ADMIN");
    const res = await mintToken(apiRequest(cookie, "POST", { name: "x", scopes: ["analytics:read"], ownerUserId: s.manager.id }, url("/auth/tokens")));
    expect(res.status).toBe(400);
    expect(await db.select().from(apiTokens)).toHaveLength(0);
  });

  it("refuses ownerUserId for a user that does not exist", async () => {
    await seedOrg();
    const cookie = await sessionCookie("ADMIN");
    const res = await mintToken(apiRequest(cookie, "POST", { name: "x", kind: "agent", agentLabel: "B", scopes: ["analytics:read"], ownerUserId: crypto.randomUUID() }, url("/auth/tokens")));
    expect(res.status).toBe(404);
  });

  it("builds the token from named fields only: a smuggled userId or createdBy is ignored", async () => {
    const s = await seedOrg();
    const cookie = await sessionCookie("ADMIN");
    const [admin] = await db.select().from(users).where(sql`${users.role} = 'ADMIN'`);
    const res = await mintToken(apiRequest(cookie, "POST", { name: "x", userId: s.manager.id, createdBy: s.manager.id, revokedAt: null, scopes: ["analytics:read"] }, url("/auth/tokens")));
    expect(res.status).toBe(201);
    const [row] = await db.select().from(apiTokens);
    expect(row).toMatchObject({ userId: admin.id, createdBy: admin.id, scopes: ["analytics:read"] });
  });

  it("rejects auto-approve limits when the owner may not create purchase orders", async () => {
    const s = await seedOrg();
    const cookie = await sessionCookie("ADMIN");
    const limits = { limitMinor: 100, dailyLimitMinor: 200, currency: "EUR" };
    const res = await mintToken(apiRequest(cookie, "POST", { ...body, ownerUserId: s.requester.id, autoApprove: limits }, url("/auth/tokens")));
    expect(res.status).toBe(400);
    expect((await res.json()).error.message).toMatch(/purchase order/i);
    const ok = await mintToken(apiRequest(cookie, "POST", { ...body, ownerUserId: s.manager.id, autoApprove: limits }, url("/auth/tokens")));
    expect(ok.status).toBe(201);
  });

  const body = { name: "bot", kind: "agent", agentLabel: "Bot", scopes: ["requisitions:read"] };

  it("only an ADMIN session can", async () => {
    await seedOrg();
    for (const role of ["REQUESTER", "MANAGER", "FINANCE"] as const) {
      const res = await mintToken(apiRequest(await sessionCookie(role), "POST", body, url("/auth/tokens")));
      expect(res.status).toBe(403);
    }
    const res = await mintToken(apiRequest(await sessionCookie("ADMIN"), "POST", body, url("/auth/tokens")));
    expect(res.status).toBe(201);
    expect((await res.json()).plaintext).toMatch(/^hxp_/);
  });

  it("refuses a plain {name} token: new tokens need explicit scopes", async () => {
    await seedOrg();
    const res = await mintToken(apiRequest(await sessionCookie("ADMIN"), "POST", { name: "x" }, url("/auth/tokens")));
    expect(res.status).toBe(400);
  });

  it("rejects unknown scopes and limits on a user token with 400", async () => {
    await seedOrg();
    const cookie = await sessionCookie("ADMIN");
    expect((await mintToken(apiRequest(cookie, "POST", { ...body, scopes: ["nope"] }, url("/auth/tokens")))).status).toBe(400);
    const limited = { name: "u", autoApprove: { limitMinor: 1, dailyLimitMinor: 2, currency: "EUR" } };
    expect((await mintToken(apiRequest(cookie, "POST", limited, url("/auth/tokens")))).status).toBe(400);
  });

  it("can set an owner with a lower role, records who minted it and audits it", async () => {
    const s = await seedOrg();
    const cookie = await sessionCookie("ADMIN");
    const [admin] = await db.select().from(users).where(sql`${users.role} = 'ADMIN'`);
    const res = await mintToken(apiRequest(cookie, "POST", { ...body, ownerUserId: s.manager.id }, url("/auth/tokens")));
    expect(res.status).toBe(201);
    const { id } = await res.json();
    const [row] = await db.select().from(apiTokens).where(sql`${apiTokens.id} = ${id}`);
    expect(row).toMatchObject({ userId: s.manager.id, createdBy: admin.id });
    const [ev] = await db.select().from(auditEvents).where(sql`${auditEvents.entityId} = ${id}`);
    expect(ev).toMatchObject({ action: "API_TOKEN_CREATED", actorUserId: admin.id });
    expect(ev.payload).toMatchObject({ ownerUserId: s.manager.id, kind: "agent", agentLabel: "Bot", scopes: ["requisitions:read"] });
    const list = await (await listTokens(apiRequest(cookie, "GET", undefined, url("/auth/tokens")))).json();
    expect(list.tokens[0]).toMatchObject({ kind: "agent", agentLabel: "Bot", scopes: ["requisitions:read"] });
  });
});

afterAll(async () => {
  await pool.end();
});
