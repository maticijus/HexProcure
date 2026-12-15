import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { pool } from "@/lib/db";
import { apiRequest, bearerRequest, idParams, sessionCookie } from "@/lib/testing/api";
import { createApiToken } from "@/lib/services/api-tokens";
import { seedOrg, truncateAll } from "@/lib/testing/seed";
import { GET as list, POST as create } from "./route";
import { GET as expiring } from "./expiring/route";
import { DELETE as remove, GET as getOne, PATCH as patch } from "./[id]/route";
import { POST as activate } from "./[id]/activate/route";
import { POST as renew } from "./[id]/renew/route";
import { POST as terminate } from "./[id]/terminate/route";

vi.mock("@/lib/timezone", async (original) => ({
  ...(await original<typeof import("@/lib/timezone")>()),
  todayIso: () => "2026-06-15",
}));

let org: Awaited<ReturnType<typeof seedOrg>>;
beforeEach(async () => {
  await truncateAll();
  org = await seedOrg();
});
afterAll(async () => {
  await pool.end();
});

const year = 2026;
const body = (patch: Record<string, unknown> = {}) => ({
  supplierId: org.supplier.id,
  title: "Office cleaning",
  type: "SERVICE",
  startDate: `${year}-01-01`,
  endDate: `${year + 1}-12-31`,
  noticePeriodDays: 30,
  totalValueMinor: 1_200_000,
  currency: "EUR",
  ownerUserId: org.finance.id,
  ...patch,
});

describe("/api/v1/contracts roles", () => {
  it("lets ADMIN and FINANCE write and every role read", async () => {
    const finance = await sessionCookie("FINANCE");
    const admin = await sessionCookie("ADMIN");
    const created = await create(apiRequest(finance, "POST", body()));
    expect(created.status).toBe(201);
    const contract = await created.json();
    expect(contract.number).toMatch(/^CTR-\d{4}$/);
    expect(contract).toMatchObject({ status: "DRAFT", effectiveStatus: "DRAFT", autoRenew: false });
    expect((await create(apiRequest(admin, "POST", body({ title: "Two" })))).status).toBe(201);

    for (const role of ["REQUESTER", "MANAGER", "FINANCE", "ADMIN"] as const) {
      const cookie = await sessionCookie(role);
      expect((await list(apiRequest(cookie))).status).toBe(200);
      expect((await getOne(apiRequest(cookie), idParams(contract.id))).status).toBe(200);
      expect((await expiring(apiRequest(cookie))).status).toBe(200);
    }
  });

  it("rejects REQUESTER and MANAGER on every write and anonymous on every read", async () => {
    const admin = await sessionCookie("ADMIN");
    const { id } = await (await create(apiRequest(admin, "POST", body()))).json();
    for (const role of ["REQUESTER", "MANAGER"] as const) {
      const c = await sessionCookie(role);
      const calls = [
        create(apiRequest(c, "POST", body())),
        patch(apiRequest(c, "PATCH", { title: "x" }), idParams(id)),
        remove(apiRequest(c, "DELETE"), idParams(id)),
        activate(apiRequest(c, "POST"), idParams(id)),
        renew(apiRequest(c, "POST", { endDate: "2099-01-01" }), idParams(id)),
        terminate(apiRequest(c, "POST", { reason: "x" }), idParams(id)),
      ];
      for (const res of await Promise.all(calls)) expect(res.status).toBe(403);
    }
    expect((await list(apiRequest(null))).status).toBe(403);
    expect((await getOne(apiRequest(null), idParams(id))).status).toBe(403);
    expect((await expiring(apiRequest(null))).status).toBe(403);
  });
});

describe("/api/v1/contracts behaviour", () => {
  it("runs create, edit, activate, renew, terminate and shows computed fields", async () => {
    const admin = await sessionCookie("ADMIN");
    const created = await (await create(apiRequest(admin, "POST", body()))).json();
    const edited = await (await patch(apiRequest(admin, "PATCH", { title: "Cleaning", noticePeriodDays: 45 }), idParams(created.id))).json();
    expect(edited).toMatchObject({ title: "Cleaning", noticeDeadline: `${year + 1}-11-16`, supplierName: org.supplier.name });

    const active = await (await activate(apiRequest(admin, "POST"), idParams(created.id))).json();
    expect(active.effectiveStatus).toBe("ACTIVE");
    expect((await activate(apiRequest(admin, "POST"), idParams(created.id))).status).toBe(409);
    expect((await patch(apiRequest(admin, "PATCH", { title: "no" }), idParams(created.id))).status).toBe(400);

    const renewed = await (await renew(apiRequest(admin, "POST", { endDate: `${year + 3}-12-31` }), idParams(created.id))).json();
    expect(renewed.endDate).toBe(`${year + 3}-12-31`);
    expect((await renew(apiRequest(admin, "POST", { endDate: `${year + 2}-12-31` }), idParams(created.id))).status).toBe(400);

    expect((await terminate(apiRequest(admin, "POST", { reason: "" }), idParams(created.id))).status).toBe(400);
    const done = await (await terminate(apiRequest(admin, "POST", { reason: "Switched supplier" }), idParams(created.id))).json();
    expect(done).toMatchObject({ status: "TERMINATED", terminationReason: "Switched supplier" });
  });

  it("deletes drafts only", async () => {
    const admin = await sessionCookie("ADMIN");
    const a = await (await create(apiRequest(admin, "POST", body()))).json();
    expect((await remove(apiRequest(admin, "DELETE"), idParams(a.id))).status).toBe(200);
    expect((await getOne(apiRequest(admin), idParams(a.id))).status).toBe(404);
    const b = await (await create(apiRequest(admin, "POST", body()))).json();
    await activate(apiRequest(admin, "POST"), idParams(b.id));
    expect((await remove(apiRequest(admin, "DELETE"), idParams(b.id))).status).toBe(409);
  });

  it("reports every validation problem at once and 404s on bad ids", async () => {
    const admin = await sessionCookie("ADMIN");
    const bad = await create(apiRequest(admin, "POST", { title: "", type: "NOPE", startDate: "2026-02-30", autoRenew: "yes", totalValueMinor: -1 }));
    expect(bad.status).toBe(400);
    const message = (await bad.json()).error.message as string;
    for (const part of ["supplierId", "title", "type", "startDate", "autoRenew", "totalValueMinor", "ownerUserId"]) {
      expect(message).toContain(part);
    }
    const terms = await create(apiRequest(admin, "POST", body({ autoRenew: true })));
    expect(terms.status).toBe(400);
    expect((await terms.json()).error.message).toContain("renewalTermMonths");
    expect((await getOne(apiRequest(admin), idParams("nope"))).status).toBe(404);
    expect((await getOne(apiRequest(admin), idParams(crypto.randomUUID()))).status).toBe(404);
    expect((await create(apiRequest(admin, "POST", body({ supplierId: crypto.randomUUID() })))).status).toBe(404);
  });

  it("answers the house list envelope with limit and offset", async () => {
    const admin = await sessionCookie("ADMIN");
    await create(apiRequest(admin, "POST", body()));
    expect(await (await list(apiRequest(admin))).json()).toMatchObject({ limit: 50, offset: 0 });
    const page = await (await list(apiRequest(admin, "GET", undefined, "http://x/api/v1/contracts?limit=7&offset=3"))).json();
    expect(page).toMatchObject({ contracts: [], limit: 7, offset: 3 });
    const soon = await (await expiring(apiRequest(admin))).json();
    expect(soon).toMatchObject({ days: 60, limit: 50, offset: 0 });
  });

  it("filters the list and validates query values", async () => {
    const admin = await sessionCookie("ADMIN");
    const soon = await (await create(apiRequest(admin, "POST", body({ title: "Soon", startDate: "2020-01-01", endDate: "2026-07-05" })))).json();
    await activate(apiRequest(admin, "POST"), idParams(soon.id));
    await create(apiRequest(admin, "POST", body({ title: "Draft" })));
    const get = async (query: string) => (await (await list(apiRequest(admin, "GET", undefined, `http://x/api/v1/contracts?${query}`))).json()).contracts;
    expect((await get("status=EXPIRING")).map((c: { title: string }) => c.title)).toEqual(["Soon"]);
    expect((await get("expiringWithinDays=30")).map((c: { title: string }) => c.title)).toEqual(["Soon"]);
    expect(await get("limit=1")).toHaveLength(1);
    expect(await get("limit=1&offset=1")).toHaveLength(1);
    expect(await get("offset=2")).toHaveLength(0);
    expect(await get(`supplierId=${org.supplier.id}&ownerId=${org.finance.id}`)).toHaveLength(2);
    for (const query of ["status=WEIRD", "limit=0", "limit=101", "offset=-1", "expiringWithinDays=abc", "supplierId=x"]) {
      expect((await list(apiRequest(admin, "GET", undefined, `http://x/api/v1/contracts?${query}`))).status).toBe(400);
    }
    const window = await (await expiring(apiRequest(admin, "GET", undefined, "http://x/api/v1/contracts/expiring?days=30"))).json();
    expect(window).toMatchObject({ days: 30 });
    expect(window.contracts.map((c: { title: string }) => c.title)).toEqual(["Soon"]);
    expect((await expiring(apiRequest(admin, "GET", undefined, "http://x/api/v1/contracts/expiring?days=-1"))).status).toBe(400);
    expect((await (await expiring(apiRequest(admin))).json()).days).toBe(60);
  });
});

describe("/api/v1/contracts with agent tokens", () => {
  const url = "http://x/api/v1/contracts";

  it("lets a scoped token draft and edit, dedupes on Idempotency-Key, never binds the company", async () => {
    const { plaintext: t } = await createApiToken({
      name: "bot", userId: org.finance.id, kind: "agent", agentLabel: "Bot", scopes: ["contracts:read", "contracts:write"],
    });
    const req = () => {
      const r = bearerRequest(t, "POST", body(), url);
      r.headers.set("idempotency-key", "k1");
      return r;
    };
    const first = await create(req());
    expect(first.status).toBe(201);
    const { id } = await first.json();
    expect((await (await create(req())).json()).id).toBe(id);
    expect((await (await list(bearerRequest(t, "GET", undefined, url))).json()).contracts).toHaveLength(1);
    expect((await patch(bearerRequest(t, "PATCH", { title: "Edited" }, `${url}/${id}`), idParams(id))).status).toBe(200);
    for (const [call, payload] of [[activate, {}], [renew, { endDate: "2099-01-01" }], [terminate, { reason: "x" }]] as const) {
      expect((await call(bearerRequest(t, "POST", payload, `${url}/${id}/x`), idParams(id))).status).toBe(403);
    }
    const readOnly = (await createApiToken({ name: "ro", userId: org.finance.id, kind: "agent", agentLabel: "Bot", scopes: ["contracts:read"] })).plaintext;
    expect((await create(bearerRequest(readOnly, "POST", body(), url))).status).toBe(403);
  });
});
