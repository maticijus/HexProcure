import { describe, it, expect, afterAll } from "vitest";
import { sql } from "drizzle-orm";
import { GET as auditRoute } from "@/app/api/v1/audit-log/route";
import { GET as activityRoute } from "@/app/api/v1/auth/tokens/[id]/activity/route";
import { db, pool } from "@/lib/db";
import { auditEvents, purchaseOrders } from "@/lib/db/schema";
import { apiRequest, idParams, sessionCookie } from "@/lib/testing/api";
import { seedOrg, truncateAll } from "@/lib/testing/seed";
import { createApiToken } from "./api-tokens";
import { listAuditLog, publicDetail } from "./audit-log";

afterAll(() => pool.end());

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";

describe("publicDetail", () => {
  it("shows the name behind an id key and drops an id it cannot name", () => {
    const names = new Map([[A, "Harbor Rope Co"]]);
    expect(publicDetail({ supplierId: A, quoteId: B, count: 5 }, names)).toEqual({ supplierId: "Harbor Rope Co", count: "5" });
  });

  it("writes nested objects and lists as key: value pairs, never raw JSON", () => {
    const text = publicDetail({ autoApprove: { currency: "EUR", limitMinor: 50000 }, scopes: ["a:read", "b:write"] });
    expect(text.autoApprove).toBe("currency: EUR, limitMinor: 50000");
    expect(text.scopes).toBe("a:read, b:write");
    expect(Object.values(text).join(" ")).not.toContain("{");
  });

  it("leaves ids out of nested objects too", () => {
    const text = publicDetail({ exceptions: [{ type: "PRICE_MISMATCH", poLineId: A, figures: { actual: 9900, expected: 8900 } }] });
    expect(text.exceptions).toBe("type: PRICE_MISMATCH, figures: actual: 9900, expected: 8900");
  });

  it("cuts long text at a separator and adds an ellipsis, never mid-word", () => {
    const long = Array.from({ length: 40 }, (_, i) => `scope${i}:write`).join(", ");
    const out = publicDetail({ scopes: long }).scopes;
    expect(out.endsWith("…")).toBe(true);
    expect(out.length).toBeLessThanOrEqual(121);
    expect(out.slice(0, -1)).toMatch(/scope\d+:write$/);
  });
});

describe("publicDetail omits empty values", () => {
  it("leaves out null and false values, top level and nested, and keeps raw keys", () => {
    const out = publicDetail({ replaced: false, previousValidUntil: null, validUntil: "2027-12-31", limitMinor: 500, nested: { a: null, b: false, c: 1 } });
    expect(out).toEqual({ validUntil: "2027-12-31", limitMinor: "500", nested: "c: 1" });
  });
});

/** Sets the time zone of every connection the pool can hand out. */
async function sessionZone(zone: string) {
  const clients = await Promise.all(Array.from({ length: pool.options.max }, () => pool.connect()));
  for (const client of clients) {
    await client.query(`SET TIME ZONE '${zone}'`);
    client.release();
  }
}

describe("audit log cursor", () => {
  const cursorOf = (ts: string) => Buffer.from(JSON.stringify([ts, A])).toString("base64url");

  it("is a 400 on both routes for a timestamp the log never hands out", async () => {
    await truncateAll();
    const s = await seedOrg();
    const { id } = await createApiToken({ name: "bot", userId: s.manager.id, kind: "agent", agentLabel: "Bot", scopes: ["requisitions:read"] });
    const cookie = await sessionCookie("ADMIN");
    const bad = [
      "2026", "1", "2026-02-30", "foo 1", "x\nFORGED 2020",
      "2026-02-30 10:00:00+00", "2026-13-01 10:00:00+00", "0000-01-01 10:00:00+00", "2026-01-01 24:00:00+00",
      "2026-01-01 10:00:00+16", "2026-01-01 10:00:00+00\n", "2026-01-01 10:00:00.1234567+00", "2026-01-01 10:00:00",
    ];
    for (const ts of bad) {
      const q = `?cursor=${cursorOf(ts)}`;
      const audit = await auditRoute(apiRequest(cookie, "GET", undefined, `http://x/api/v1/audit-log${q}`));
      const activity = await activityRoute(apiRequest(cookie, "GET", undefined, `http://x/api/v1/auth/tokens/${id}/activity${q}`), idParams(id));
      for (const res of [audit, activity]) {
        expect(res.status, JSON.stringify(ts)).toBe(400);
        expect(await res.json()).toEqual({ error: { code: "VALIDATION", message: "cursor is not valid" } });
      }
    }
  });

  it.each([
    ["UTC", "+00"],
    ["Asia/Kolkata", "+05:30"],
    ["America/St_Johns", "-03:30"],
  ])("pages through every row with the handed out cursor in %s", async (zone, offset) => {
    await truncateAll();
    const s = await seedOrg();
    const fractions = ["", ".1", ".12", ".123", ".1234", ".12345", ".123456", ".123456"];
    await db.insert(auditEvents).values(
      fractions.map((f) => ({
        entityType: "supplier", entityId: crypto.randomUUID(), action: "CREATED", actorUserId: s.manager.id,
        createdAt: sql`${`2026-01-31 23:59:59${f}+00`}::timestamptz`,
      })),
    );
    await sessionZone(zone);
    try {
      const full = (await listAuditLog({ limit: 100 })).items.map((i) => i.id);
      const paged: string[] = [];
      let cursor: string | undefined;
      do {
        const page = await listAuditLog({ limit: 1, cursor });
        paged.push(...page.items.map((i) => i.id));
        cursor = page.nextCursor ?? undefined;
        if (cursor) expect(JSON.parse(Buffer.from(cursor, "base64url").toString())[0].endsWith(offset)).toBe(true);
      } while (cursor);
      expect(full).toHaveLength(fractions.length);
      expect(paged).toEqual(full);
    } finally {
      await sessionZone("UTC");
    }
  });
});

describe("audit log record currency of a purchase order", () => {
  it("is the currency of the order", async () => {
    await truncateAll();
    const org = await seedOrg();
    const [po] = await db.insert(purchaseOrders).values({ supplierId: org.supplier.id, costCenterId: org.cc.id, currency: "CZK" }).returning();
    await db.insert(auditEvents).values({ entityType: "purchase_order", entityId: po.id, action: "CREATED", actorUserId: org.manager.id, payload: { total: 4100 } });
    const { items } = await listAuditLog({ entityType: "purchase_order", limit: 10 });
    expect(items).toMatchObject([{ currency: "CZK", detail: { total: "4100" } }]);
  });
});
