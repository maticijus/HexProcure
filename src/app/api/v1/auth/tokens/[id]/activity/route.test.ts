import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { eq } from "drizzle-orm";
import { db, pool } from "@/lib/db";
import { agentRefusals, apiTokens, users } from "@/lib/db/schema";
import { seedOrg, truncateAll } from "@/lib/testing/seed";
import { apiRequest, bearerRequest, idParams, sessionCookie } from "@/lib/testing/api";
import { legacyToken } from "@/lib/testing/tokens";
import { createApiToken } from "@/lib/services/api-tokens";
import { startSession } from "@/lib/services/sessions";
import { SESSION_COOKIE } from "@/lib/auth";
import { GET } from "./route";

beforeEach(async () => {
  await truncateAll();
});
afterAll(async () => {
  await pool.end();
});

const url = (id: string, query = "") => `http://x/api/v1/auth/tokens/${id}/activity${query}`;

async function agent() {
  const s = await seedOrg();
  const { id, plaintext } = await createApiToken({ name: "bot", userId: s.manager.id, kind: "agent", agentLabel: "Bot", scopes: ["requisitions:read"] });
  return { s, id, plaintext };
}
async function signedIn(role: "REQUESTER" | "MANAGER" | "FINANCE") {
  const [user] = await db.insert(users).values({ name: role, email: `${role}-${crypto.randomUUID()}@hex.test`, role }).returning();
  return { userId: user.id, cookie: `${SESSION_COOKIE}=${await startSession(user.id)}` };
}
const get = (cookie: string | null, id: string, query = "") => GET(apiRequest(cookie, "GET", undefined, url(id, query)), idParams(id));

describe("GET /auth/tokens/:id/activity", () => {
  it("answers 403 signed out, also for a bad id", async () => {
    const { id } = await agent();
    expect((await get(null, id)).status).toBe(403);
    expect((await get(null, "nope")).status).toBe(403);
    expect((await get("hexprocure_session=forged", id)).status).toBe(403);
  });

  it("answers 403 to every Authorization header, the agent's own, a full token of an ADMIN and a malformed one included", async () => {
    const { id, plaintext } = await agent();
    const [admin] = await db.insert(users).values({ name: "A", email: "a@hex.test", role: "ADMIN" }).returning();
    for (const bearer of [plaintext, (await legacyToken(admin.id)).plaintext, "hxp_unknown"]) {
      expect((await GET(bearerRequest(bearer, "GET", undefined, url(id)), idParams(id))).status).toBe(403);
    }
    const cookie = await sessionCookie("ADMIN");
    const malformed = await GET(new Request(url(id), { headers: { authorization: "Basic abc", cookie } }), idParams(id));
    expect(malformed.status).toBe(403);
  });

  async function mine(userId: string, kind: "agent" | "user" = "agent") {
    return createApiToken({ name: "t", userId, scopes: ["requisitions:read"], ...(kind === "agent" ? { kind, agentLabel: "Mine" } : {}) });
  }

  it("answers 200 to an ADMIN and to the owner, also for a revoked or expired token", async () => {
    const { s, id } = await agent();
    const admin = await sessionCookie("ADMIN");
    const theirs = await get(admin, id);
    expect(theirs.status).toBe(200);
    for (const role of ["REQUESTER", "MANAGER", "FINANCE"] as const) {
      const { cookie, userId } = await signedIn(role);
      const own = await mine(userId);
      expect((await get(cookie, own.id)).status, role).toBe(200);
      expect(await (await get(cookie, own.id)).json()).toEqual(await (await get(admin, own.id)).json());
      await db.update(apiTokens).set({ revokedAt: new Date(), expiresAt: new Date(0) }).where(eq(apiTokens.id, own.id));
      expect((await get(cookie, own.id)).status, `${role} revoked`).toBe(200);
    }
    expect(s.manager.id).toBeTruthy();
  });

  it("answers one 404 body for everything else", async () => {
    const { s, id } = await agent();
    const admin = await sessionCookie("ADMIN");
    const responses = [await get(admin, (await mine(s.manager.id, "user")).id), await get(admin, crypto.randomUUID())];
    for (const role of ["REQUESTER", "MANAGER", "FINANCE"] as const) {
      const { cookie, userId } = await signedIn(role);
      responses.push(await get(cookie, id), await get(cookie, (await mine(userId, "user")).id), await get(cookie, crypto.randomUUID()));
    }
    const bodies = await Promise.all(responses.map((r) => r.json()));
    expect(responses.map((r) => r.status)).toEqual(responses.map(() => 404));
    expect(new Set(bodies.map((b) => JSON.stringify(b))).size).toBe(1);
  });

  it("gives nothing to the person who minted the token for someone else", async () => {
    const s = await seedOrg();
    const { cookie, userId } = await signedIn("MANAGER");
    const minted = await createApiToken({ name: "t", userId: s.finance.id, createdBy: userId, kind: "agent", agentLabel: "Theirs", scopes: ["requisitions:read"] });
    expect((await get(cookie, minted.id)).status).toBe(404);
  });

  it("answers 400 to a signed-in reader for no UUID or a bad limit", async () => {
    const { id } = await agent();
    const cookie = await sessionCookie("FINANCE");
    expect((await get(cookie, "nope")).status).toBe(400);
    expect((await get(await sessionCookie("ADMIN"), id, "?limit=0")).status).toBe(400);
  });

  it("holds the agreed fields and no other", async () => {
    const { id } = await agent();
    await db.insert(agentRefusals).values({ tokenId: id, day: new Date().toISOString().slice(0, 10), method: "GET", route: "/budgets", status: 403, code: "SCOPE" });
    const body = await (await get(await sessionCookie("ADMIN"), id)).json();
    expect(Object.keys(body)).toEqual(["token", "done", "refused"]);
    expect(Object.keys(body.token)).toEqual(["id", "label", "ownerName", "scopes", "createdAt", "expiresAt", "revokedAt", "lastUsedAt", "autoApprove"]);
    expect(body.token.autoApprove).toBeNull();
    expect(Object.keys(body.done)).toEqual(["items", "nextCursor"]);
    expect(Object.keys(body.refused)).toEqual(["items", "retentionDays"]);
    expect(body.refused.retentionDays).toBe(90);
    expect(Object.keys(body.refused.items[0])).toEqual(["day", "method", "route", "status", "code", "count", "firstAt", "lastAt", "entityId"]);
  });
});
