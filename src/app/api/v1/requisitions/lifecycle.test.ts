import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { eq } from "drizzle-orm";
import { db, pool } from "@/lib/db";
import { approvals, requisitions, users } from "@/lib/db/schema";
import { seedOrg, createRequisitionWithLine, truncateAll } from "@/lib/testing/seed";
import { apiRequest, bearerRequest, idParams, sessionCookie } from "@/lib/testing/api";
import { legacyToken } from "@/lib/testing/tokens";
import { createApiToken } from "@/lib/services/api-tokens";
import { POST as submit } from "./[id]/submit/route";
import { POST as withdraw } from "./[id]/withdraw/route";
import { POST as cancel } from "./[id]/cancel/route";
import { PATCH } from "./[id]/route";

beforeEach(async () => {
  await truncateAll();
});
afterAll(async () => {
  await pool.end();
});

async function cookieOf(userId: string) {
  const { startSession } = await import("@/lib/services/sessions");
  const { SESSION_COOKIE } = await import("@/lib/auth");
  return `${SESSION_COOKIE}=${await startSession(userId)}`;
}

async function setup() {
  const s = await seedOrg();
  const r = await createRequisitionWithLine(s.manager.id, s.supplier.id, s.cc.id, 1, 5_000);
  const body = (extra: Record<string, unknown> = {}) => ({ supplierId: s.supplier.id, costCenterId: s.cc.id, lines: [{ description: "x", quantity: 2, unitPriceMinor: 100 }], ...extra });
  return { s, r, body };
}

describe("requisition lifecycle routes", () => {
  it("every API token is refused on withdraw, edit and cancel, legacy:full included", async () => {
    const { s, r, body } = await setup();
    const tokens = [
      (await legacyToken(s.manager.id)).plaintext,
      (await createApiToken({ name: "scoped", userId: s.manager.id, scopes: ["requisitions:write", "requisitions:read"] })).plaintext,
      (await createApiToken({ name: "bot", userId: s.manager.id, kind: "agent", agentLabel: "Bot", scopes: ["requisitions:write"] })).plaintext,
    ];
    for (const t of tokens) {
      expect((await withdraw(bearerRequest(t, "POST", {}), idParams(r.id))).status).toBe(403);
      expect((await PATCH(bearerRequest(t, "PATCH", body()), idParams(r.id))).status).toBe(403);
      expect((await PATCH(bearerRequest(t, "PATCH", {}), idParams(r.id))).status).toBe(403);
      expect((await cancel(bearerRequest(t, "POST", {}), idParams(r.id))).status).toBe(403);
    }
  });

  it("an edit runs the same validation as create", async () => {
    const { r, body } = await setup();
    const cookie = await sessionCookie("REQUESTER");
    for (const bad of [{ lines: [] }, { supplierId: "nope" }, { currency: "XXX" }, { clientReference: "  " }, { lines: [{ description: "", quantity: 0, unitPriceMinor: -1 }] }]) {
      const res = await PATCH(apiRequest(cookie, "PATCH", body(bad)), idParams(r.id));
      expect(res.status, JSON.stringify(bad)).toBe(400);
      expect((await res.json()).error.code).toBe("VALIDATION");
    }
  });

  it("answers 403, 200, 409 across withdraw, edit and cancel", async () => {
    const { s, r, body } = await setup();
    const cookieOf = async (userId: string) => {
      const { startSession } = await import("@/lib/services/sessions");
      const { SESSION_COOKIE } = await import("@/lib/auth");
      return `${SESSION_COOKIE}=${await startSession(userId)}`;
    };
    const owner = await cookieOf(s.manager.id);
    const other = await cookieOf(s.finance.id);
    const [admin] = await db.insert(users).values({ name: "Ada", email: `a-${crypto.randomUUID()}@hex.test`, role: "ADMIN" }).returning();
    const adminCookie = await cookieOf(admin.id);
    expect((await submit(apiRequest(owner, "POST", {}), idParams(r.id))).status).toBe(200);
    expect((await withdraw(apiRequest(other, "POST", {}), idParams(r.id))).status).toBe(403);
    expect((await withdraw(apiRequest(owner, "POST", {}), idParams(r.id))).status).toBe(200);
    expect((await withdraw(apiRequest(owner, "POST", {}), idParams(r.id))).status).toBe(409);
    expect((await PATCH(apiRequest(owner, "PATCH", body()), idParams(r.id))).status).toBe(200);
    expect((await submit(apiRequest(owner, "POST", {}), idParams(r.id))).status).toBe(200);
    expect((await cancel(apiRequest(owner, "POST", {}), idParams(r.id))).status).toBe(403);
    expect((await cancel(apiRequest(adminCookie, "POST", {}), idParams(r.id))).status).toBe(200);
    expect((await submit(apiRequest(owner, "POST", {}), idParams(r.id))).status).toBe(409);
    const all = await db.select().from(approvals).where(eq(approvals.requisitionId, r.id));
    expect(all.length).toBe(2);
    expect(all.every((a) => a.supersededAt !== null)).toBe(true);
  });

  it("a PATCH without clientReference keeps the stored reference", async () => {
    const { s, r, body } = await setup();
    const cookie = await cookieOf(s.manager.id);
    expect((await PATCH(apiRequest(cookie, "PATCH", body({ clientReference: "PO-REF-1" })), idParams(r.id))).status).toBe(200);
    expect((await PATCH(apiRequest(cookie, "PATCH", body()), idParams(r.id))).status).toBe(200);
    const [row] = await db.select().from(requisitions).where(eq(requisitions.id, r.id));
    expect(row.clientReference).toBe("PO-REF-1");
  });

  it("a replay after a withdraw starts no second round", async () => {
    const { s, r } = await setup();
    const { plaintext } = await createApiToken({ name: "bot", userId: s.manager.id, kind: "agent", agentLabel: "Bot", scopes: ["requisitions:write"] });
    const send = () => submit(bearerRequest(plaintext, "POST", undefined, "http://x/api/v1/requisitions/x/submit", { "idempotency-key": "k-2" }), idParams(r.id));
    const first = await send();
    expect(first.status).toBe(200);
    const cookie = await cookieOf(s.manager.id);
    expect((await withdraw(apiRequest(cookie, "POST", {}), idParams(r.id))).status).toBe(200);
    const second = await send();
    expect(second.status).toBe(200);
    expect(second.headers.get("idempotent-replay")).toBe("true");
    expect(await second.json()).toEqual(await first.json());
    const rounds = await db.select().from(approvals).where(eq(approvals.requisitionId, r.id));
    expect(rounds.length).toBe(1);
    expect(rounds.every((a) => a.supersededAt !== null)).toBe(true);
  });
});
