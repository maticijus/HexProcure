import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from "vitest";
import { eq } from "drizzle-orm";
import { NextRequest } from "next/server";
import { proxy } from "@/proxy";
import { db, pool } from "@/lib/db";
import { agentRefusals, apiTokens, users } from "@/lib/db/schema";
import { resetRateLimits } from "@/lib/api/request-guards";
import { seedOrg, truncateAll } from "@/lib/testing/seed";
import { createApiToken } from "@/lib/services/api-tokens";
import { recordRateLimited, resetRefusalState } from "./agent-refusals";

const ENTITY = "6b0e8c3e-1d5a-4a57-9a8a-3f5f1d2b7c11";
const PATH = `https://p.example.com/api/v1/approvals/${ENTITY}/decide?q=1`;

beforeEach(async () => {
  await truncateAll();
  resetRefusalState();
  resetRateLimits();
  vi.stubEnv("RATE_LIMIT_MUTATION_PER_MIN", "1");
});
afterEach(() => vi.unstubAllEnvs());
afterAll(async () => {
  await pool.end();
});

const request = (authorization: string) => new NextRequest(PATH, { method: "POST", headers: { authorization } });
const rows = () => db.select().from(agentRefusals);

async function token(userId: string, kind: "agent" | "user" = "agent") {
  return createApiToken({ name: "bot", userId, scopes: ["requisitions:read"], ...(kind === "agent" ? { kind, agentLabel: "Bot" } : {}) });
}

describe("a rate limited agent request", () => {
  it("is counted per token, and the answer is the plain 429", async () => {
    const s = await seedOrg();
    const first = await token(s.manager.id);
    const second = await token(s.manager.id);
    expect((await proxy(request(`Bearer ${first.plaintext}`))).status).toBe(200);
    expect(await rows()).toEqual([]);
    const limited = await proxy(request(`Bearer ${first.plaintext}`));
    expect(limited.status).toBe(429);
    expect(limited.headers.get("retry-after")).toBeTruthy();
    expect(await limited.json()).toEqual({ error: { code: "RATE_LIMITED", message: "Too many requests" } });
    await proxy(request(`Bearer ${first.plaintext}`));
    await proxy(request(`Bearer ${second.plaintext}`));
    expect((await rows()).map((r) => [r.tokenId, r.count]).sort()).toEqual([[first.id, 2], [second.id, 1]].sort());
    expect((await rows())[0]).toMatchObject({ method: "POST", route: "/approvals/:id/decide", status: 429, code: "RATE_LIMITED", lastEntityId: ENTITY });
  });

  it("writes nothing for a token that would not verify, for a user token, or without a bearer", async () => {
    const s = await seedOrg();
    const revoked = await token(s.manager.id);
    await db.update(apiTokens).set({ revokedAt: new Date() }).where(eq(apiTokens.id, revoked.id));
    const expired = await token(s.manager.id);
    await db.update(apiTokens).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(apiTokens.id, expired.id));
    const gone = await token(s.finance.id);
    await db.update(users).set({ deactivatedAt: new Date() }).where(eq(users.id, s.finance.id));
    const person = await token(s.manager.id, "user");
    await proxy(request("Bearer hxp_unknown"));
    for (const plaintext of ["hxp_unknown", revoked.plaintext, expired.plaintext, gone.plaintext, person.plaintext]) {
      expect((await proxy(request(`Bearer ${plaintext}`))).status).toBe(429);
    }
    expect((await proxy(request("Basic abc"))).status).toBe(429);
    expect(await rows()).toEqual([]);
  });

  it("stops writing after 30 a minute, still answers 429, and starts again in the next minute", async () => {
    const s = await seedOrg();
    const t = await token(s.manager.id);
    for (let i = 0; i < 32; i++) await proxy(request(`Bearer ${t.plaintext}`));
    expect(await rows()).toMatchObject([{ count: 30 }]);
    expect((await proxy(request(`Bearer ${t.plaintext}`))).status).toBe(429);
    await recordRateLimited(request(`Bearer ${t.plaintext}`), Date.now() + 61_000);
    expect(await rows()).toMatchObject([{ count: 31 }]);
  });

  it("does not hang the 429 on a locked token row, and counts the write when it gets through", async () => {
    const s = await seedOrg();
    const locked = await token(s.manager.id);
    const other = await token(s.manager.id);
    await proxy(request(`Bearer ${locked.plaintext}`));
    const holder = await pool.connect();
    try {
      await holder.query("BEGIN");
      await holder.query("SELECT id FROM api_tokens WHERE id = $1 FOR UPDATE", [locked.id]);
      const answer = await Promise.race([
        proxy(request(`Bearer ${locked.plaintext}`)),
        new Promise<null>((resolve) => setTimeout(resolve, 1500, null)),
      ]);
      expect(answer?.status).toBe(429);
      await proxy(request(`Bearer ${other.plaintext}`));
      expect((await rows()).map((r) => r.tokenId)).toEqual([other.id]);
    } finally {
      await holder.query("ROLLBACK");
      holder.release();
    }
    await vi.waitFor(async () => expect(await rows()).toHaveLength(2));
    await proxy(request(`Bearer ${locked.plaintext}`));
    expect((await rows()).find((r) => r.tokenId === locked.id)?.count).toBe(2);
  });

  it("logs a write that fails after the 429 was answered", async () => {
    const s = await seedOrg();
    const t = await token(s.manager.id);
    await proxy(request(`Bearer ${t.plaintext}`));
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const late = new Promise((_, reject) => setTimeout(reject, 500, new Error("down")));
    const execute = vi.spyOn(db, "execute").mockReturnValueOnce(late as never);
    expect((await proxy(request(`Bearer ${t.plaintext}`))).status).toBe(429);
    expect(log).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(log).toHaveBeenCalledTimes(1));
    expect(log).toHaveBeenCalledWith("[agent-refusals] not recorded", "Error");
    execute.mockRestore();
    log.mockRestore();
  });

  it("still answers 429 when the write fails", async () => {
    const s = await seedOrg();
    const t = await token(s.manager.id);
    await proxy(request(`Bearer ${t.plaintext}`));
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const execute = vi.spyOn(db, "execute").mockRejectedValueOnce(new Error("down"));
    expect((await proxy(request(`Bearer ${t.plaintext}`))).status).toBe(429);
    execute.mockRestore();
    log.mockRestore();
  });
});
