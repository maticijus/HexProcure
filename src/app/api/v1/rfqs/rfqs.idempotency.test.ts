import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { db, pool } from "@/lib/db";
import { quotes, requisitions, rfqs } from "@/lib/db/schema";
import { seedOrg, truncateAll } from "@/lib/testing/seed";
import { apiRequest, bearerRequest, idParams, sessionCookie } from "@/lib/testing/api";
import { createApiToken } from "@/lib/services/api-tokens";
import { POST as create } from "./route";
import { GET as detail } from "./[id]/route";
import { POST as send } from "./[id]/send/route";
import { POST as recordQuote } from "./[id]/quotes/route";
import { POST as award } from "./[id]/award/route";

beforeEach(truncateAll);
afterAll(() => pool.end());

type Handler = (request: Request, ctx: { params: Promise<{ id: string }> }) => Promise<Response>;

function post(route: Handler, token: string, path: string, body: unknown, key: string | null, id = "") {
  const extra: Record<string, string> = key ? { "idempotency-key": key } : {};
  return route(bearerRequest(token, "POST", body, `http://x/api/v1/rfqs${path}`, extra), idParams(id));
}

describe("Idempotency-Key on sourcing writes", () => {
  it("replays create, quote and award with one rfq, one quote and one requisition", async () => {
    const org = await seedOrg();
    const { plaintext } = await createApiToken({
      name: "agent", userId: org.manager.id, kind: "agent", agentLabel: "Bot",
      scopes: ["sourcing:write", "sourcing:send", "sourcing:read"],
      autoApprove: { limitMinor: 10_000, dailyLimitMinor: 20_000, currency: "EUR" },
    });
    const body = { title: "Chairs", costCenterId: org.cc.id, lines: [{ description: "Chair", quantity: 2 }], supplierIds: [org.supplier.id] };

    const a = await post(create as Handler, plaintext, "", body, "c1");
    const b = await post(create as Handler, plaintext, "", body, "c1");
    expect(a.status).toBe(201);
    expect(b.headers.get("idempotent-replay")).toBe("true");
    const made = await a.json();
    expect(await b.json()).toEqual(made);
    expect(await db.select().from(rfqs)).toHaveLength(1);

    expect((await post(send, plaintext, `/${made.id}/send`, undefined, null, made.id)).status).toBe(200);
    const view = await detail(bearerRequest(plaintext, "GET", undefined, `http://x/api/v1/rfqs/${made.id}`), idParams(made.id));
    const lines = (await view.json()).lines as { id: string }[];
    const quote = { supplierId: org.supplier.id, prices: [{ rfqLineId: lines[0].id, unitPriceMinor: 100 }] };

    const q1 = await post(recordQuote, plaintext, `/${made.id}/quotes`, quote, "q1", made.id);
    const q2 = await post(recordQuote, plaintext, `/${made.id}/quotes`, quote, "q1", made.id);
    expect(q1.status).toBe(201);
    expect(q2.headers.get("idempotent-replay")).toBe("true");
    const quoted = await q1.json();
    expect(await q2.json()).toEqual(quoted);
    expect(await db.select().from(quotes)).toHaveLength(1);

    const w1 = await post(award, plaintext, `/${made.id}/award`, { quoteId: quoted.quoteId }, "a1", made.id);
    const w2 = await post(award, plaintext, `/${made.id}/award`, { quoteId: quoted.quoteId }, "a1", made.id);
    expect(w1.status).toBe(201);
    expect(w2.status).toBe(201);
    expect(w2.headers.get("idempotent-replay")).toBe("true");
    expect(await w2.json()).toEqual(await w1.json());
    expect(await db.select().from(requisitions)).toHaveLength(1);
  });

  it("a token request can never confirm an expired quote", async () => {
    const org = await seedOrg();
    const { plaintext } = await createApiToken({
      name: "agent", userId: org.manager.id, kind: "agent", agentLabel: "Bot",
      scopes: ["sourcing:write", "sourcing:send", "sourcing:read"],
      autoApprove: { limitMinor: 10_000, dailyLimitMinor: 20_000, currency: "EUR" },
    });
    const made = await (await post(create as Handler, plaintext, "", { title: "T", costCenterId: org.cc.id, lines: [{ description: "Chair", quantity: 1 }], supplierIds: [org.supplier.id] }, null)).json();
    await post(send, plaintext, `/${made.id}/send`, undefined, null, made.id);
    const lines = (await (await detail(bearerRequest(plaintext, "GET", undefined, `http://x/api/v1/rfqs/${made.id}`), idParams(made.id))).json()).lines as { id: string }[];
    const q = await (await post(recordQuote, plaintext, `/${made.id}/quotes`, { supplierId: org.supplier.id, validUntil: "2020-01-01", prices: [{ rfqLineId: lines[0].id, unitPriceMinor: 5 }] }, null, made.id)).json();

    const plain = await post(award, plaintext, `/${made.id}/award`, { quoteId: q.quoteId }, null, made.id);
    expect(plain.status).toBe(409);
    const confirmed = await post(award, plaintext, `/${made.id}/award`, { quoteId: q.quoteId, confirmExpired: true }, null, made.id);
    expect(confirmed.status).toBe(403);
    expect((await confirmed.json()).error.message).toMatch(/person|human|owner/i);
    expect(await db.select().from(requisitions)).toHaveLength(0);
  });

  it("a token cannot re-record an expired quote or widen its validity; a person can", async () => {
    const org = await seedOrg();
    const { plaintext } = await createApiToken({
      name: "agent", userId: org.manager.id, kind: "agent", agentLabel: "Bot",
      scopes: ["sourcing:write", "sourcing:send", "sourcing:read"],
      autoApprove: { limitMinor: 10_000, dailyLimitMinor: 20_000, currency: "EUR" },
    });
    const made = await (await post(create as Handler, plaintext, "", { title: "T", costCenterId: org.cc.id, lines: [{ description: "Chair", quantity: 1 }], supplierIds: [org.supplier.id] }, null)).json();
    await post(send, plaintext, `/${made.id}/send`, undefined, null, made.id);
    const view = async () => (await (await detail(bearerRequest(plaintext, "GET", undefined, `http://x/api/v1/rfqs/${made.id}`), idParams(made.id))).json());
    const lineId = (await view()).lines[0].id as string;
    const rec = (validUntil: string | null, token = plaintext) =>
      recordQuote(bearerRequest(token, "POST", { supplierId: org.supplier.id, validUntil, prices: [{ rfqLineId: lineId, unitPriceMinor: 5 }] }, `http://x/api/v1/rfqs/${made.id}/quotes`), idParams(made.id));

    expect((await rec("2099-01-01")).status).toBe(201);
    expect((await rec("2099-06-01")).status).toBe(403);
    expect((await rec(null)).status).toBe(403);
    expect((await rec("2098-01-01")).status).toBe(201);
    expect((await view()).quotes[0]).toMatchObject({ validUntil: "2098-01-01", enteredByAgent: "Bot" });

    const cookie = await sessionCookie("MANAGER");
    const human = await recordQuote(apiRequest(cookie, "POST", { supplierId: org.supplier.id, validUntil: "2020-01-01", prices: [{ rfqLineId: lineId, unitPriceMinor: 5 }] }), idParams(made.id));
    expect(human.status).toBe(201);
    expect((await view()).quotes[0].enteredByAgent).toBeNull();
    expect((await rec("2020-01-01")).status).toBe(403);
    expect((await rec("2099-01-01")).status).toBe(403);
  });
});
