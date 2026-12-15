import { describe, it, expect, beforeEach, afterAll, vi } from "vitest";
import { sql } from "drizzle-orm";
import { db, pool } from "@/lib/db";
import { apiTokens, idempotencyKeys, requisitions, purchaseOrders } from "@/lib/db/schema";
import { seedOrg, truncateAll, createRequisitionWithLine } from "@/lib/testing/seed";
import { bearerRequest, idParams, sessionCookie } from "@/lib/testing/api";
import { createApiToken } from "@/lib/services/api-tokens";
import { GET as listReqsGet, POST as createReq } from "@/app/api/v1/requisitions/route";
import { POST as sendPo } from "@/app/api/v1/purchase-orders/[id]/send/route";
import { POST as submit } from "@/app/api/v1/requisitions/[id]/submit/route";
import { POST as createRfq } from "@/app/api/v1/rfqs/route";
import { POST as sendRfq } from "@/app/api/v1/rfqs/[id]/send/route";
import { supportsIdempotency } from "./idempotency";

beforeEach(async () => {
  await truncateAll();
});

async function setup() {
  const s = await seedOrg();
  const { plaintext } = await createApiToken({
    name: "b", userId: s.manager.id, kind: "agent", agentLabel: "Bot",
    scopes: ["requisitions:write", "purchase-orders:write"],
    autoApprove: { limitMinor: 10_000, dailyLimitMinor: 20_000, currency: "EUR" },
  });
  const body = { supplierId: s.supplier.id, costCenterId: s.cc.id, lines: [{ description: "x", quantity: 1, unitPriceMinor: 100 }] };
  return { s, plaintext, body };
}
const post = (t: string, body: unknown, key?: string) =>
  createReq(bearerRequest(t, "POST", body, "http://x/api/v1/requisitions", key ? { "idempotency-key": key } : {}));

describe("Idempotency-Key", () => {
  it("returns the first response for a retry and creates one resource", async () => {
    const { plaintext, body } = await setup();
    const a = await post(plaintext, body, "k1");
    const b = await post(plaintext, body, "k1");
    expect(a.status).toBe(201);
    expect(b.status).toBe(201);
    expect(await b.json()).toEqual(await a.json());
    expect(await db.select().from(requisitions)).toHaveLength(1);
  });

  it("without a key, or with another key, creates again", async () => {
    const { plaintext, body } = await setup();
    await post(plaintext, body);
    await post(plaintext, body);
    await post(plaintext, body, "a");
    await post(plaintext, body, "b");
    expect(await db.select().from(requisitions)).toHaveLength(4);
  });

  it("rejects the same key on a different request", async () => {
    const { plaintext, body } = await setup();
    await post(plaintext, body, "k");
    const res = await post(plaintext, { ...body, lines: [{ description: "y", quantity: 2, unitPriceMinor: 5 }] }, "k");
    expect(res.status).toBe(422);
  });

  it("does not cache failures, so a corrected retry can succeed", async () => {
    const { plaintext, body } = await setup();
    expect((await post(plaintext, { ...body, lines: [] }, "k")).status).toBe(400);
    expect((await post(plaintext, body, "k")).status).toBe(201);
    expect((await post(plaintext, { ...body, lines: [] }, "k")).status).toBe(422);
  });

  it("a retried submit returns the same result and orders once", async () => {
    const { s, plaintext } = await setup();
    const r = await createRequisitionWithLine(s.manager.id, s.supplier.id, s.cc.id, 1, 5_000);
    const go = () => submit(bearerRequest(plaintext, "POST", undefined, `http://x/api/v1/requisitions/${r.id}/submit`, { "idempotency-key": "s1" }), idParams(r.id));
    const a = await go();
    const b = await go();
    expect(a.status).toBe(200);
    expect(await b.json()).toEqual(await a.json());
    expect(await db.select().from(purchaseOrders)).toHaveLength(1);
  });

  it("concurrent retries run the handler once", async () => {
    const { plaintext, body } = await setup();
    const results = await Promise.all([1, 2, 3].map(() => post(plaintext, body, "same")));
    expect(await db.select().from(requisitions)).toHaveLength(1);
    expect(results.filter((r) => r.status === 201).length).toBeGreaterThanOrEqual(1);
    expect(results.every((r) => r.status === 201 || r.status === 409)).toBe(true);
  });

  it("keeps the key and returns the result when storing the response fails", async () => {
    const { plaintext, body } = await setup();
    const original = db.update.bind(db);
    let calls = 0;
    // call 1 is the token's last_used_at stamp; call 2 is storing the response
    const spy = vi.spyOn(db, "update").mockImplementation(((table: never) => {
      if (++calls === 2) throw new Error("db hiccup");
      return original(table);
    }) as never);
    const first = await post(plaintext, body, "k");
    spy.mockRestore();
    expect(first.status).toBe(201);
    const retry = await post(plaintext, body, "k");
    expect(retry.status).toBe(409);
    expect(await db.select().from(requisitions)).toHaveLength(1);
  });

  it("never re-claims an unfinished key, however old: a slow handler must not run twice", async () => {
    const { plaintext, body } = await setup();
    expect((await post(plaintext, body, "old")).status).toBe(201);
    await db.update(idempotencyKeys).set({ statusCode: null, response: null, createdAt: new Date(Date.now() - 11 * 60_000) });
    const res = await post(plaintext, body, "old");
    expect(res.status).toBe(409);
    expect((await res.json()).error.code).toBe("IDEMPOTENCY_UNCERTAIN");
    expect(await db.select().from(requisitions)).toHaveLength(1);
  });

  it("answers 409 for a fresh in-flight key", async () => {
    const { plaintext, body } = await setup();
    const first = await post(plaintext, body, "fresh");
    const [row] = await db.select().from(idempotencyKeys);
    await db.update(idempotencyKeys).set({ statusCode: null, response: null, createdAt: new Date(Date.now() - 5_000) }).where(sql`${idempotencyKeys.key} = ${row.key}`);
    expect(first.status).toBe(201);
    const res = await post(plaintext, body, "fresh");
    expect(res.status).toBe(409);
    expect((await res.json()).error.code).toBe("IDEMPOTENCY_IN_PROGRESS");
  });

  it("expires completed keys after 24 hours and purges old rows when claiming", async () => {
    const { plaintext, body } = await setup();
    await post(plaintext, body, "day");
    await db.update(idempotencyKeys).set({ createdAt: new Date(Date.now() - 25 * 3_600_000) });
    expect((await post(plaintext, body, "day")).status).toBe(201);
    expect(await db.select().from(requisitions)).toHaveLength(2);
    const [tok] = await db.select().from(apiTokens);
    await db.insert(idempotencyKeys).values([
      { tokenId: tok.id, key: "ancient", requestHash: "x", statusCode: 201, response: {}, createdAt: new Date(Date.now() - 30 * 3_600_000) },
      { tokenId: tok.id, key: "stuck", requestHash: "x", createdAt: new Date(Date.now() - 20 * 60_000) },
    ]);
    await post(plaintext, body, "trigger");
    const keys = (await db.select().from(idempotencyKeys)).map((r) => r.key).sort();
    expect(keys).toEqual(["day", "stuck", "trigger"]);
  });

  it("releases the key when the handler fails, so a corrected retry can run", async () => {
    const { plaintext, body } = await setup();
    expect((await post(plaintext, { ...body, supplierId: crypto.randomUUID() }, "thrown")).status).toBeGreaterThanOrEqual(400);
    expect(await db.select().from(idempotencyKeys)).toHaveLength(0);
    expect((await post(plaintext, body, "thrown")).status).toBe(201);
  });

  it("rejects Idempotency-Key with 400 on token routes that do not support it", async () => {
    await setup();
    const reader = await createApiToken({ name: "r", userId: (await db.select().from(apiTokens))[0].userId, scopes: ["requisitions:read"] });
    const res = await listReqsGet(bearerRequest(reader.plaintext, "GET", undefined, "http://x/api/v1/requisitions", { "idempotency-key": "k" }));
    expect(res.status).toBe(200);
    const [t] = await db.select().from(apiTokens);
    const other = await createApiToken({ name: "o", userId: t.userId, scopes: ["purchase-orders:write"] });
    const send = await sendPo(
      bearerRequest(other.plaintext, "POST", {}, "http://x/api/v1/purchase-orders/00000000-0000-0000-0000-000000000000/send", { "idempotency-key": "k" }),
      idParams("00000000-0000-0000-0000-000000000000"),
    );
    expect(send.status).toBe(400);
    expect((await send.json()).error.message).toMatch(/Idempotency-Key/);
  });

  it("is ignored for session requests", async () => {
    const { body } = await setup();
    const cookie = await sessionCookie("REQUESTER");
    const mk = () => createReq(new Request("http://x/api/v1/requisitions", {
      method: "POST", body: JSON.stringify(body), headers: { cookie, "idempotency-key": "z", "content-type": "application/json" },
    }));
    await mk();
    await mk();
    expect(await db.select().from(requisitions)).toHaveLength(2);
  });
});

afterAll(async () => {
  await pool.end();
});

describe("sending an RFQ", () => {
  it("is a supported idempotent route", () => {
    expect(supportsIdempotency("POST", "/rfqs/abc/send")).toBe(true);
    expect(supportsIdempotency("POST", "/rfqs/abc/close")).toBe(false);
  });

  it("replays a retry with the same key instead of acting twice", async () => {
    const s = await seedOrg();
    const { plaintext } = await createApiToken({ name: "b", userId: s.manager.id, kind: "agent", agentLabel: "Bot", scopes: ["sourcing:write", "sourcing:send", "sourcing:read"] });
    const created = await createRfq(
      bearerRequest(plaintext, "POST", { title: "Monitors", lines: [{ description: "27 inch", quantity: 3 }], supplierIds: [s.supplier.id] }, "http://x/api/v1/rfqs"),
    );
    const { id } = await created.json();
    const send = () => sendRfq(bearerRequest(plaintext, "POST", undefined, `http://x/api/v1/rfqs/${id}/send`, { "idempotency-key": "send-1" }), idParams(id));
    const first = await send();
    expect(first.status).toBe(200);
    const again = await send();
    expect(again.status).toBe(200);
    expect(again.headers.get("idempotent-replay")).toBe("true");
  });
});
