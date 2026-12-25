import { describe, it, expect, beforeEach, afterAll, vi } from "vitest";
import { createHash } from "node:crypto";
import { db, pool } from "@/lib/db";
import { agentRefusals, idempotencyKeys } from "@/lib/db/schema";
import { seedOrg, truncateAll } from "@/lib/testing/seed";
import { bearerRequest } from "@/lib/testing/api";
import { createApiToken } from "@/lib/services/api-tokens";
import { resetRefusalState } from "@/lib/services/agent-refusals";
import { POST as createReq } from "@/app/api/v1/requisitions/route";

beforeEach(async () => {
  await truncateAll();
  resetRefusalState();
});
afterAll(async () => {
  await pool.end();
});

async function agent() {
  const s = await seedOrg();
  const { id, plaintext } = await createApiToken({ name: "bot", userId: s.manager.id, kind: "agent", agentLabel: "Bot", scopes: ["requisitions:write"] });
  const body = JSON.stringify({ supplierId: s.supplier.id, costCenterId: s.cc.id, currency: "EUR", lines: [{ description: "Chair", quantity: 1, unitPriceMinor: 100 }] });
  const send = (key: string, payload = body) =>
    createReq(bearerRequest(plaintext, "POST", payload, "http://x/api/v1/requisitions", { "idempotency-key": key }));
  const claim = (key: string, ageSeconds: number) =>
    db.insert(idempotencyKeys).values({
      tokenId: id, key, createdAt: new Date(Date.now() - ageSeconds * 1000),
      requestHash: createHash("sha256").update(`POST /api/v1/requisitions\n${body}`).digest("hex"),
    });
  return { id, send, claim };
}

const recorded = async () => (await db.select().from(agentRefusals)).map((r) => [r.status, r.code, r.route, r.count]);

describe("idempotency refusals are counted", () => {
  it("a key reused for another request", async () => {
    const a = await agent();
    expect((await a.send("k")).status).toBe(201);
    const res = await a.send("k", "{}");
    expect(res.status).toBe(422);
    expect((await res.json()).error.code).toBe("VALIDATION");
    expect(await recorded()).toEqual([[422, "IDEMPOTENCY_MISMATCH", "/requisitions", 1]]);
    expect((await a.send("k", "{}")).status).toBe(422);
    expect(await recorded()).toEqual([[422, "IDEMPOTENCY_MISMATCH", "/requisitions", 2]]);
  });

  it("a request still running, then one that never reported back", async () => {
    const a = await agent();
    await a.claim("new", 1);
    await a.claim("old", 120);
    expect((await a.send("new")).status).toBe(409);
    expect((await a.send("old")).status).toBe(409);
    expect((await recorded()).map((r) => r[1]).sort()).toEqual(["IDEMPOTENCY_IN_PROGRESS", "IDEMPOTENCY_UNCERTAIN"]);
  });

  it("a key released between the claim and the read", async () => {
    const a = await agent();
    const insert = vi.spyOn(db, "insert").mockImplementationOnce(
      () => ({ values: () => ({ onConflictDoNothing: () => ({ returning: async () => [] }) }) }) as never,
    );
    const res = await a.send("gone");
    insert.mockRestore();
    expect(res.status).toBe(409);
    expect((await res.json()).error.code).toBe("INVALID_STATE");
    expect(await recorded()).toEqual([[409, "IDEMPOTENCY_RELEASED", "/requisitions", 1]]);
  });

  it("not the 400 for a key that is too long", async () => {
    const a = await agent();
    expect((await a.send("x".repeat(201))).status).toBe(400);
    expect(await recorded()).toEqual([]);
  });
});
