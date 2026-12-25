import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { db, pool } from "@/lib/db";
import { agentRefusals, users } from "@/lib/db/schema";
import { seedOrg, truncateAll } from "@/lib/testing/seed";
import { apiRequest, bearerRequest, idParams, sessionCookie } from "@/lib/testing/api";
import { legacyToken } from "@/lib/testing/tokens";
import { createApiToken } from "@/lib/services/api-tokens";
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
const get = (cookie: string | null, id: string, query = "") => GET(apiRequest(cookie, "GET", undefined, url(id, query)), idParams(id));

describe("GET /auth/tokens/:id/activity", () => {
  it("answers 403 without a cookie and to every role below ADMIN, also for a bad id", async () => {
    const { id } = await agent();
    expect((await get(null, id)).status).toBe(403);
    for (const role of ["REQUESTER", "MANAGER", "FINANCE"] as const) {
      const cookie = await sessionCookie(role);
      expect((await get(cookie, id)).status, role).toBe(403);
      expect((await get(cookie, "nope")).status, role).toBe(403);
    }
  });

  it("answers 403 to every API token, a full token of an ADMIN included", async () => {
    const { id, plaintext } = await agent();
    const [admin] = await db.insert(users).values({ name: "A", email: "a@hex.test", role: "ADMIN" }).returning();
    for (const bearer of [plaintext, (await legacyToken(admin.id)).plaintext]) {
      expect((await GET(bearerRequest(bearer, "GET", undefined, url(id)), idParams(id))).status).toBe(403);
    }
  });

  it("answers 200 to an ADMIN session, 404 for a person's token or an unknown id with one body, 400 for no UUID", async () => {
    const { s, id } = await agent();
    const person = await createApiToken({ name: "mine", userId: s.manager.id, scopes: ["requisitions:read"] });
    const cookie = await sessionCookie("ADMIN");
    expect((await get(cookie, id)).status).toBe(200);
    const personRes = await get(cookie, person.id);
    const unknown = await get(cookie, crypto.randomUUID());
    expect([personRes.status, unknown.status]).toEqual([404, 404]);
    expect(await personRes.json()).toEqual(await unknown.json());
    expect((await get(cookie, "nope")).status).toBe(400);
    expect((await get(cookie, id, "?limit=0")).status).toBe(400);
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
