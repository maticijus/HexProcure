import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { db, pool } from "@/lib/db";
import { auditEvents, requisitions } from "@/lib/db/schema";
import { seedOrg, truncateAll } from "@/lib/testing/seed";
import { apiRequest, bearerRequest, sessionCookie } from "@/lib/testing/api";
import { createApiToken } from "@/lib/services/api-tokens";
import { GET } from "./route";

beforeEach(truncateAll);
afterAll(() => pool.end());

const TOKEN_ID = "11111111-2222-3333-4444-555555555555";
const get = (cookie: string | null, query = "") => GET(apiRequest(cookie, "GET", undefined, `http://x/api/v1/audit-log${query}`));

async function seedRows() {
  const org = await seedOrg();
  const entity = crypto.randomUUID();
  const agent = (label: string, i: number) => ({
    entityType: "requisition", entityId: entity, action: i % 2 ? "SUBMITTED" : "CREATED", actorUserId: org.manager.id,
    payload: { total: i, token: { id: TOKEN_ID, kind: "agent", label }, apiSecret: "s3cret", note: "<b>x</b>" },
  });
  await db.insert(auditEvents).values([
    ...[1, 2, 3].map((i) => agent("Bot A", i)),
    ...[1, 2].map((i) => agent("Bot B", i)),
    { entityType: "supplier", entityId: crypto.randomUUID(), action: "CREATED", actorUserId: org.requester.id, payload: { name: "Acme" } },
    { entityType: "supplier", entityId: crypto.randomUUID(), action: "ARCHIVED", actorUserId: org.requester.id },
  ]);
  return { org };
}

describe("GET /api/v1/audit-log access", () => {
  it("is ADMIN only for sessions", async () => {
    await seedRows();
    expect((await get(null)).status).toBe(403);
    for (const role of ["REQUESTER", "MANAGER", "FINANCE"] as const) {
      expect((await get(await sessionCookie(role))).status).toBe(403);
    }
    expect((await get(await sessionCookie("ADMIN"))).status).toBe(200);
  });

  it("is closed to every API token, even an admin's", async () => {
    const org = await seedOrg();
    const { plaintext } = await createApiToken({ name: "plain", userId: org.manager.id, kind: "user", scopes: ["requisitions:read"] });
    expect((await GET(bearerRequest(plaintext, "GET", undefined, "http://x/api/v1/audit-log"))).status).toBe(403);
  });
});

describe("GET /api/v1/audit-log content", () => {
  it("filters by agent label and returns only that agent's rows", async () => {
    await seedRows();
    const admin = await sessionCookie("ADMIN");
    const json = await (await get(admin, "?agentLabel=Bot%20A")).json();
    expect(json.items).toHaveLength(3);
    for (const item of json.items) expect(item.via).toEqual({ kind: "agent", label: "Bot A" });
    const none = await (await get(admin, "?agentLabel=Nobody")).json();
    expect(none.items).toHaveLength(0);
  });

  it("never exposes token ids or secret-looking values", async () => {
    await seedRows();
    const text = await (await get(await sessionCookie("ADMIN"))).text();
    expect(text).not.toContain(TOKEN_ID);
    expect(text).not.toContain("s3cret");
    expect(text).toContain("<b>x</b>");
  });

  it("filters by action, entity type, actor and date range", async () => {
    const { org } = await seedRows();
    const admin = await sessionCookie("ADMIN");
    const count = async (q: string) => (await (await get(admin, q)).json()).items.length;
    expect(await count("?entityType=supplier")).toBe(2);
    expect(await count("?action=ARCHIVED")).toBe(1);
    expect(await count(`?actorUserId=${org.requester.id}`)).toBe(2);
    const today = new Date().toISOString().slice(0, 10);
    expect(await count(`?from=${today}&to=${today}`)).toBe(7);
    expect(await count("?to=2020-01-01")).toBe(0);
    expect(await count("?from=2999-01-01")).toBe(0);
  });

  it("rejects bad filters and an over-large page", async () => {
    const admin = await sessionCookie("ADMIN");
    for (const q of ["?limit=101", "?limit=0", "?from=yesterday", "?actorUserId=x", "?cursor=junk"]) {
      expect((await get(admin, q)).status).toBe(400);
    }
  });

  it("pages stably over rows that share a timestamp, with no repeats or gaps", async () => {
    const org = await seedOrg();
    await db.execute(
      (await import("drizzle-orm")).sql`INSERT INTO audit_events (entity_type, entity_id, action, actor_user_id, created_at)
        SELECT 'requisition', gen_random_uuid(), 'A' || g, ${org.manager.id}, '2026-01-01T00:00:00Z' FROM generate_series(1, 7) g`,
    );
    const admin = await sessionCookie("ADMIN");
    const seen: string[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < 5; page++) {
      const json: { items: { id: string }[]; nextCursor: string | null } = await (await get(admin, `?limit=3${cursor ? `&cursor=${cursor}` : ""}`)).json();
      seen.push(...json.items.map((i) => i.id));
      cursor = json.nextCursor;
      if (!cursor) break;
    }
    expect(seen).toHaveLength(7);
    expect(new Set(seen).size).toBe(7);
    const all = (await (await get(admin, "?limit=100")).json()).items.map((i: { id: string }) => i.id);
    expect(seen).toEqual(all);
  });
});

describe("audit log entity currency", () => {
  it("gives the entity's currency for rows whose payload has none, and null when it cannot be resolved", async () => {
    const org = await seedOrg();
    const [r] = await db.insert(requisitions).values({ requesterId: org.requester.id, supplierId: org.supplier.id, costCenterId: org.cc.id, currency: "CZK" }).returning();
    await db.insert(auditEvents).values([
      { entityType: "requisition", entityId: r.id, action: "CREATED", actorUserId: org.manager.id, payload: { totalMinor: 5000 } },
      { entityType: "supplier", entityId: crypto.randomUUID(), action: "CREATED", actorUserId: org.manager.id, payload: { totalMinor: 5000 } },
    ]);
    const items = (await (await get(await sessionCookie("ADMIN"))).json()).items as { entityType: string; currency: string | null; detail: Record<string, string> }[];
    expect(items.find((i) => i.entityType === "requisition")).toMatchObject({ currency: "CZK", detail: { totalMinor: "5000" } });
    expect(items.find((i) => i.entityType === "supplier")!.currency).toBeNull();
  });
});

describe("audit log detail text", () => {
  it("names user references, writes lists as comma text and leaves out ids it cannot name", async () => {
    const org = await seedOrg();
    await db.insert(auditEvents).values({
      entityType: "api_token", entityId: crypto.randomUUID(), action: "API_TOKEN_CREATED", actorUserId: org.manager.id,
      payload: { ownerUserId: org.requester.id, userId: crypto.randomUUID(), scopes: ["requisitions:read", "requisitions:write"], kind: "agent" },
    });
    const item = (await (await get(await sessionCookie("ADMIN"))).json()).items[0];
    expect(item.detail.ownerUserId).toBe(org.requester.name);
    expect(item.detail).not.toHaveProperty("userId");
    expect(item.detail.scopes).toBe("requisitions:read, requisitions:write");
    expect(item.detail.kind).toBe("agent");
  });

  it("names a supplier reference by the supplier's name", async () => {
    const org = await seedOrg();
    await db.insert(auditEvents).values({
      entityType: "rfq", entityId: crypto.randomUUID(), action: "QUOTE_RECORDED", actorUserId: org.manager.id,
      payload: { supplierId: org.supplier.id, quoteId: crypto.randomUUID() },
    });
    const item = (await (await get(await sessionCookie("ADMIN"))).json()).items[0];
    expect(item.detail.supplierId).toBe(org.supplier.name);
    expect(item.detail).not.toHaveProperty("quoteId");
  });
});
