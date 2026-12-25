import { describe, it, expect, beforeEach, afterAll, vi } from "vitest";
import { eq } from "drizzle-orm";
import { db, pool } from "@/lib/db";
import { agentRefusals, apiTokens, users } from "@/lib/db/schema";
import { seedOrg, truncateAll, createRequisitionWithLine } from "@/lib/testing/seed";
import { apiRequest, bearerRequest, idParams, sessionCookie } from "@/lib/testing/api";
import { createApiToken } from "@/lib/services/api-tokens";
import { resetRefusalState } from "@/lib/services/agent-refusals";
import { POST as decide } from "@/app/api/v1/approvals/[id]/decide/route";
import { GET as listReqs } from "@/app/api/v1/requisitions/route";
import { POST as order } from "@/app/api/v1/requisitions/[id]/order/route";
import { GET as entities } from "@/app/api/v1/meta/entities/route";
import { POST as mint } from "@/app/api/v1/auth/tokens/route";

beforeEach(async () => {
  await truncateAll();
  resetRefusalState();
});
afterAll(async () => {
  await pool.end();
});

const url = (p: string) => `http://x/api/v1${p}`;
const rows = () => db.select().from(agentRefusals);

async function token(userId: string, scopes: string[] = ["requisitions:read"], kind: "agent" | "user" = "agent") {
  return createApiToken({ name: "bot", userId, scopes, ...(kind === "agent" ? { kind, agentLabel: "Bot" } : {}) });
}
const decideWith = (plaintext: string, id: string = crypto.randomUUID(), extra: Record<string, string> = {}) =>
  decide(bearerRequest(plaintext, "POST", { decision: "approve" }, url(`/approvals/${id}/decide?x=1`), extra), idParams(id));

describe("who writes a refusal row", () => {
  it("writes none for an unknown, revoked or expired token, a deactivated owner, a user token or a 401", async () => {
    const s = await seedOrg();
    const revoked = await token(s.manager.id);
    await db.update(apiTokens).set({ revokedAt: new Date() }).where(eq(apiTokens.id, revoked.id));
    const expired = await token(s.manager.id);
    await db.update(apiTokens).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(apiTokens.id, expired.id));
    const gone = await token(s.finance.id);
    await db.update(users).set({ deactivatedAt: new Date() }).where(eq(users.id, s.finance.id));
    const person = await token(s.manager.id, ["requisitions:read"], "user");

    for (const plaintext of ["hxp_unknown", revoked.plaintext, expired.plaintext, gone.plaintext, person.plaintext]) {
      expect((await decideWith(plaintext)).status).toBe(403);
    }
    const malformed = await listReqs(new Request(url("/requisitions"), { headers: { authorization: "Basic abc" } }));
    expect(malformed.status).toBe(401);
    expect(await rows()).toEqual([]);
  });

  it("counts an agent token refused for scope, and keeps each token's row apart", async () => {
    const s = await seedOrg();
    const first = await token(s.manager.id);
    const second = await token(s.manager.id);
    const entity = crypto.randomUUID();
    expect((await decideWith(first.plaintext, entity)).status).toBe(403);
    expect(await rows()).toMatchObject([
      { tokenId: first.id, method: "POST", route: "/approvals/:id/decide", status: 403, code: "SCOPE", count: 1, lastEntityId: entity },
    ]);
    const [before] = await rows();
    await decideWith(first.plaintext);
    expect(await rows()).toMatchObject([{ tokenId: first.id, count: 2, firstAt: before.firstAt }]);
    await decideWith(second.plaintext);
    const byToken = Object.fromEntries((await rows()).map((r) => [r.tokenId, r.count]));
    expect(byToken).toEqual({ [first.id]: 2, [second.id]: 1 });
  });

  it("records the scope refusal of requireScope as SCOPE", async () => {
    const s = await seedOrg();
    const t = await token(s.manager.id);
    const res = await entities(bearerRequest(t.plaintext, "GET", undefined, url("/meta/entities?type=invoice")));
    expect(res.status).toBe(403);
    expect(await rows()).toMatchObject([{ route: "/meta/entities", code: "SCOPE", lastEntityId: null }]);
  });

  it("records a service refusal with the code of the error", async () => {
    const s = await seedOrg();
    const t = await token(s.manager.id, ["purchase-orders:write"]);
    const req = await createRequisitionWithLine(s.requester.id, s.supplier.id, s.cc.id, 1, 1000);
    const res = await order(bearerRequest(t.plaintext, "POST", {}, url(`/requisitions/${req.id}/order`)), idParams(req.id));
    expect(res.status).toBe(409);
    expect(await rows()).toMatchObject([{ status: 409, code: "INVALID_STATE", route: "/requisitions/:id/order", lastEntityId: req.id }]);
  });
});

describe("the key holds closed values only", () => {
  it("counts 50 ids under one pattern in one row", async () => {
    const s = await seedOrg();
    const t = await token(s.manager.id);
    for (let i = 0; i < 50; i++) await decideWith(t.plaintext);
    expect(await rows()).toMatchObject([{ count: 50 }]);
  });

  it("uses (unlisted) and OTHER, and ignores 400 and 404", async () => {
    const s = await seedOrg();
    const t = await token(s.manager.id, ["requisitions:read", "purchase-orders:write"]);
    await listReqs(bearerRequest(t.plaintext, "OPTIONS", undefined, url("/nope/at/all")));
    expect(await rows()).toMatchObject([{ method: "OTHER", route: "(unlisted)" }]);
    await truncateAll();
    const s2 = await seedOrg();
    const t2 = await token(s2.manager.id, ["requisitions:write", "purchase-orders:write"]);
    const missing = crypto.randomUUID();
    const notFound = await order(bearerRequest(t2.plaintext, "POST", {}, url(`/requisitions/${missing}/order`)), idParams(missing));
    expect(notFound.status).toBe(404);
    expect((await decideWith(t2.plaintext, missing, { "idempotency-key": "k" })).status).toBe(400);
    expect((await rows()).filter((r) => r.status === 400 || r.status === 404)).toEqual([]);
    expect(s.manager.id).toBeTruthy();
  });
});

describe("a refusal answers as before", () => {
  it("keeps status, body and headers when the write fails", async () => {
    const s = await seedOrg();
    const t = await token(s.manager.id);
    const id = crypto.randomUUID();
    const snapshot = async (res: Response) => ({ status: res.status, body: await res.json(), headers: [...res.headers] });
    const written = await snapshot(await decideWith(t.plaintext, id));
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const insert = vi.spyOn(db, "insert").mockImplementation(() => {
      throw new Error("write failed");
    });
    const failed = await snapshot(await decideWith(t.plaintext, id));
    insert.mockRestore();
    log.mockRestore();
    expect(failed).toEqual(written);
    expect(written).toMatchObject({ status: 403, body: { error: { code: "FORBIDDEN", message: "Token cannot call this endpoint" } } });
  });

  it("keeps the body of the ADMIN role refusal", async () => {
    await seedOrg();
    const res = await mint(apiRequest(await sessionCookie("MANAGER"), "POST", { name: "x" }, url("/auth/tokens")));
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: { code: "FORBIDDEN", message: "Requires ADMIN role" } });
    expect(await rows()).toEqual([]);
  });
});
