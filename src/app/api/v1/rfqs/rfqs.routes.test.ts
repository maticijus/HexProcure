import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { db, pool } from "@/lib/db";
import { costCenters, suppliers } from "@/lib/db/schema";
import { truncateAll } from "@/lib/testing/seed";
import { apiRequest, idParams, sessionCookie } from "@/lib/testing/api";
import { GET as list, POST as create } from "./route";
import { GET as detail, PATCH as patch } from "./[id]/route";
import { POST as send } from "./[id]/send/route";
import { POST as close } from "./[id]/close/route";
import { POST as cancel } from "./[id]/cancel/route";
import { POST as award } from "./[id]/award/route";
import { POST as recordQuote } from "./[id]/quotes/route";
import { POST as withdraw } from "./[id]/quotes/[quoteId]/withdraw/route";

beforeEach(truncateAll);
afterAll(() => pool.end());

const quoteCtx = (id: string, quoteId: string) => ({ params: Promise.resolve({ id, quoteId }) });

async function setup() {
  const [a, b] = await db
    .insert(suppliers)
    .values([{ name: "Alpha", email: "alpha@sup.test" }, { name: "Beta", email: "beta@sup.test" }])
    .returning();
  const [cc] = await db.insert(costCenters).values({ name: "Ops" }).returning();
  const cookies = {
    requester: await sessionCookie("REQUESTER"),
    manager: await sessionCookie("MANAGER"),
    finance: await sessionCookie("FINANCE"),
    admin: await sessionCookie("ADMIN"),
  };
  return { a, b, cc, cookies };
}

const body = (s: Awaited<ReturnType<typeof setup>>) => ({
  title: "Laptops",
  currency: "EUR",
  costCenterId: s.cc.id,
  lines: [{ description: "Laptop", quantity: 2, unit: "pcs" }, { description: "Dock", quantity: 2 }],
  supplierIds: [s.a.id, s.b.id],
});

async function created(s: Awaited<ReturnType<typeof setup>>, cookie = s.cookies.requester) {
  const res = await create(apiRequest(cookie, "POST", body(s)));
  expect(res.status).toBe(201);
  return (await res.json()) as { id: string; number: string; status: string };
}

describe("authentication and validation", () => {
  it("requires a session on every route", async () => {
    const id = crypto.randomUUID();
    const none = apiRequest(null, "POST", {});
    expect((await list(apiRequest(null))).status).toBe(403);
    expect((await create(none)).status).toBe(403);
    expect((await detail(apiRequest(null), idParams(id))).status).toBe(403);
    expect((await patch(apiRequest(null, "PATCH", {}), idParams(id))).status).toBe(403);
    for (const route of [send, close, cancel, award, recordQuote]) {
      expect((await route(none, idParams(id))).status).toBe(403);
    }
    expect((await withdraw(none, quoteCtx(id, id))).status).toBe(403);
  });

  it("returns 400 with every problem for a bad body and 400 for a bad id", async () => {
    const s = await setup();
    const res = await create(apiRequest(s.cookies.requester, "POST", { title: "", lines: [], supplierIds: [] }));
    expect(res.status).toBe(400);
    expect((await res.json()).error.message).toMatch(/title.*lines.*supplierIds/);
    expect((await detail(apiRequest(s.cookies.requester), idParams("nope"))).status).toBe(400);
    expect((await detail(apiRequest(s.cookies.requester), idParams(crypto.randomUUID()))).status).toBe(404);
  });
});

describe("create, read and update", () => {
  it("any signed-in role creates a DRAFT RFQ, lists and reads it", async () => {
    const s = await setup();
    for (const cookie of Object.values(s.cookies)) await created(s, cookie);
    const res = await list(apiRequest(s.cookies.requester, "GET", undefined, "http://x/api/v1/rfqs?status=DRAFT&limit=2"));
    const json = await res.json();
    expect(res.status).toBe(200);
    expect(json).toMatchObject({ limit: 2, offset: 0 });
    expect(json.rfqs).toHaveLength(2);
    expect(json.rfqs[0]).toMatchObject({ status: "DRAFT", supplierCount: 2, quoteCount: 0 });
    expect((await list(apiRequest(s.cookies.requester, "GET", undefined, "http://x/api/v1/rfqs?status=NOPE"))).status).toBe(400);

    const rfq = await created(s);
    const got = await detail(apiRequest(s.cookies.requester), idParams(rfq.id));
    expect(await got.json()).toMatchObject({ number: rfq.number, status: "DRAFT", lines: [{ description: "Laptop" }, { description: "Dock" }], comparison: [] });
  });

  it("patches a DRAFT, not another user's RFQ and not after send", async () => {
    const s = await setup();
    const rfq = await created(s);
    const ok = await patch(apiRequest(s.cookies.requester, "PATCH", { title: "Notebooks" }), idParams(rfq.id));
    expect(ok.status).toBe(200);
    const other = await sessionCookie("REQUESTER");
    expect((await patch(apiRequest(other, "PATCH", { title: "x" }), idParams(rfq.id))).status).toBe(403);
    await send(apiRequest(s.cookies.manager, "POST"), idParams(rfq.id));
    expect((await patch(apiRequest(s.cookies.requester, "PATCH", { title: "late" }), idParams(rfq.id))).status).toBe(409);
  });
});

describe("role mapping for actions", () => {
  it("a REQUESTER cannot send, quote, close or award; MANAGER, FINANCE and ADMIN can", async () => {
    const s = await setup();
    const rfq = await created(s);
    const asRequester = (c: string) => apiRequest(c, "POST", {});
    expect((await send(asRequester(s.cookies.requester), idParams(rfq.id))).status).toBe(403);

    const sent = await send(apiRequest(s.cookies.manager, "POST"), idParams(rfq.id));
    expect(sent.status).toBe(200);
    expect(await sent.json()).toMatchObject({ status: "SENT", emailed: [], notEmailed: [{ reason: "NOT_CONFIGURED" }, { reason: "NOT_CONFIGURED" }] });

    const lines = (await (await detail(apiRequest(s.cookies.manager), idParams(rfq.id))).json()).lines as { id: string }[];
    const quoteBody = (supplierId: string, p: number) => ({ supplierId, prices: lines.map((l) => ({ rfqLineId: l.id, unitPriceMinor: p })) });
    expect((await recordQuote(apiRequest(s.cookies.requester, "POST", quoteBody(s.a.id, 5)), idParams(rfq.id))).status).toBe(403);
    const qa = await recordQuote(apiRequest(s.cookies.finance, "POST", quoteBody(s.a.id, 500)), idParams(rfq.id));
    expect(qa.status).toBe(201);
    const qb = (await (await recordQuote(apiRequest(s.cookies.admin, "POST", quoteBody(s.b.id, 400)), idParams(rfq.id))).json()) as { quoteId: string; totalMinor: number };
    expect(qb.totalMinor).toBe(1600);

    const compared = await (await detail(apiRequest(s.cookies.requester), idParams(rfq.id))).json();
    expect(compared.comparison.find((c: { supplierId: string }) => c.supplierId === s.b.id)).toMatchObject({ lowestTotal: true, totalMinor: 1600 });

    expect((await close(asRequester(s.cookies.requester), idParams(rfq.id))).status).toBe(403);
    expect((await award(apiRequest(s.cookies.requester, "POST", { quoteId: qb.quoteId }), idParams(rfq.id))).status).toBe(403);
    expect((await award(apiRequest(s.cookies.manager, "POST", { quoteId: "bad" }), idParams(rfq.id))).status).toBe(400);
    const won = await award(apiRequest(s.cookies.manager, "POST", { quoteId: qb.quoteId }), idParams(rfq.id));
    expect(won.status).toBe(201);
    expect(await won.json()).toMatchObject({ totalMinor: 1600 });
    expect((await award(apiRequest(s.cookies.manager, "POST", { quoteId: qb.quoteId }), idParams(rfq.id))).status).toBe(409);
  });

  it("withdraws a quote, closes and cancels", async () => {
    const s = await setup();
    const rfq = await created(s);
    await send(apiRequest(s.cookies.manager, "POST"), idParams(rfq.id));
    const lines = (await (await detail(apiRequest(s.cookies.manager), idParams(rfq.id))).json()).lines as { id: string }[];
    const q = (await (await recordQuote(apiRequest(s.cookies.manager, "POST", { supplierId: s.a.id, prices: lines.map((l) => ({ rfqLineId: l.id, unitPriceMinor: 1 })) }), idParams(rfq.id))).json()) as { quoteId: string };
    expect((await withdraw(apiRequest(s.cookies.requester, "POST"), quoteCtx(rfq.id, q.quoteId))).status).toBe(403);
    expect((await withdraw(apiRequest(s.cookies.manager, "POST"), quoteCtx(rfq.id, q.quoteId))).status).toBe(200);
    expect((await withdraw(apiRequest(s.cookies.manager, "POST"), quoteCtx(rfq.id, crypto.randomUUID()))).status).toBe(404);
    expect((await close(apiRequest(s.cookies.manager, "POST"), idParams(rfq.id))).status).toBe(200);
    expect((await cancel(apiRequest(s.cookies.manager, "POST"), idParams(rfq.id))).status).toBe(200);
    expect((await cancel(apiRequest(s.cookies.manager, "POST"), idParams(rfq.id))).status).toBe(409);
  });

  it("a person confirms an expired quote; a different cost center is a 400", async () => {
    const s = await setup();
    const rfq = await created(s);
    await send(apiRequest(s.cookies.manager, "POST"), idParams(rfq.id));
    const lines = (await (await detail(apiRequest(s.cookies.manager), idParams(rfq.id))).json()).lines as { id: string }[];
    const q = (await (await recordQuote(apiRequest(s.cookies.manager, "POST", { supplierId: s.a.id, validUntil: "2020-01-01", prices: lines.map((l) => ({ rfqLineId: l.id, unitPriceMinor: 1 })) }), idParams(rfq.id))).json()) as { quoteId: string };
    expect((await award(apiRequest(s.cookies.manager, "POST", { quoteId: q.quoteId }), idParams(rfq.id))).status).toBe(409);
    expect((await award(apiRequest(s.cookies.manager, "POST", { quoteId: q.quoteId, confirmExpired: "yes" }), idParams(rfq.id))).status).toBe(400);
    const [other] = await db.insert(costCenters).values({ name: "Elsewhere" }).returning();
    expect((await award(apiRequest(s.cookies.manager, "POST", { quoteId: q.quoteId, confirmExpired: true, costCenterId: other.id }), idParams(rfq.id))).status).toBe(400);
    expect((await award(apiRequest(s.cookies.manager, "POST", { quoteId: q.quoteId, confirmExpired: true }), idParams(rfq.id))).status).toBe(201);
  });
});
