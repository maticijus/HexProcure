import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { createHash } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { db, pool } from "@/lib/db";
import { apiTokens, users } from "@/lib/db/schema";
import { seedOrg, truncateAll } from "@/lib/testing/seed";
import { legacyToken } from "@/lib/testing/tokens";
import {
  createApiToken,
  verifyApiToken,
  listApiTokens,
  revokeApiToken,
} from "./api-tokens";

beforeEach(async () => {
  await truncateAll();
});

describe("createApiToken", () => {
  it("returns plaintext once and stores only the hash", async () => {
    const s = await seedOrg();
    const result = await createApiToken({ name: "cron", userId: s.requester.id, scopes: ["analytics:read"] });

    expect(result.plaintext.startsWith("hxp_")).toBe(true);

    const [row] = await db.select().from(apiTokens);
    expect(row.tokenHash).toBe(createHash("sha256").update(result.plaintext).digest("hex"));
    expect(JSON.stringify(row)).not.toContain(result.plaintext);
  });

  it("requires a name and an existing user", async () => {
    const s = await seedOrg();
    await expect(createApiToken({ name: "", userId: s.requester.id, scopes: ["analytics:read"] })).rejects.toMatchObject({
      code: "VALIDATION",
    });
    await expect(
      createApiToken({ name: "x", userId: "00000000-0000-0000-0000-000000000000", scopes: ["analytics:read"] }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("verifyApiToken", () => {
  it("resolves a valid token to its owning user", async () => {
    const s = await seedOrg();
    const { plaintext } = await createApiToken({ name: "cron", userId: s.manager.id, scopes: ["analytics:read"] });

    const actor = await verifyApiToken(plaintext);
    expect(actor).toMatchObject({ id: s.manager.id, role: "MANAGER" });
    expect(actor!.token.id).toBeTruthy();

    const [row] = await db.select().from(apiTokens);
    expect(row.lastUsedAt).toBeTruthy();
  });

  it("rejects unknown, revoked, and garbage tokens with null", async () => {
    const s = await seedOrg();
    const { plaintext } = await createApiToken({ name: "t", userId: s.manager.id, scopes: ["analytics:read"] });
    const [row] = await db.select().from(apiTokens);
    await db.update(apiTokens).set({ revokedAt: new Date() }).where(eq(apiTokens.id, row.id));

    expect(await verifyApiToken(plaintext)).toBeNull(); // revoked
    expect(await verifyApiToken("hxp_unknown")).toBeNull();
    expect(await verifyApiToken("garbage")).toBeNull();
    expect(await verifyApiToken("")).toBeNull();
  });
});

describe("listing + revocation", () => {
  it("lists metadata without secrets", async () => {
    const s = await seedOrg();
    await createApiToken({ name: "one", userId: s.requester.id, scopes: ["analytics:read"] });
    await createApiToken({ name: "two", userId: s.requester.id, scopes: ["analytics:read"] });

    const tokens = await listApiTokens(s.requester.id);
    expect(tokens.map((t) => t.name).sort()).toEqual(["one", "two"]);
    for (const t of tokens) {
      expect(t).not.toHaveProperty("tokenHash");
      expect(JSON.stringify(t)).not.toMatch(/[a-z0-9]{43}/);
    }
  });

  it("lists only the caller's own tokens unless agents are asked for", async () => {
    const s = await seedOrg();
    await createApiToken({ name: "mine", userId: s.requester.id, scopes: ["analytics:read"] });
    await createApiToken({ name: "bot", userId: s.manager.id, kind: "agent", agentLabel: "Bot", scopes: ["requisitions:read"] });
    expect((await listApiTokens(s.requester.id)).map((t) => t.name)).toEqual(["mine"]);
    expect((await listApiTokens(s.requester.id, { includeAgents: true })).map((t) => t.name).sort()).toEqual(["bot", "mine"]);
  });

  it("revokes by id", async () => {
    const s = await seedOrg();
    const created = await createApiToken({ name: "n", userId: s.requester.id, scopes: ["analytics:read"] });
    await revokeApiToken(created.id);
    const [row] = await db.select().from(apiTokens);
    expect(row.revokedAt).toBeTruthy();
  });
});

describe("scopes and agent tokens", () => {
  const agent = (s: { manager: { id: string } }, extra: Record<string, unknown> = {}) => ({
    name: "buyer-bot", userId: s.manager.id, kind: "agent" as const, agentLabel: "Buyer Bot",
    scopes: ["requisitions:read", "requisitions:write"], ...extra,
  });

  it("a token without explicit scopes is refused: legacy:full only comes from the backfill", async () => {
    const s = await seedOrg();
    await expect(createApiToken({ name: "cron", userId: s.manager.id })).rejects.toMatchObject({ code: "VALIDATION" });
  });

  it("a backfilled legacy token resolves as a user token with legacy:full", async () => {
    const s = await seedOrg();
    const { plaintext } = await legacyToken(s.manager.id);
    expect(await verifyApiToken(plaintext)).toMatchObject({
      token: { kind: "user", scopes: ["legacy:full"], agentLabel: null, limits: null },
    });
  });

  it("limits the agent label to 80 characters, in the service and in the database", async () => {
    const s = await seedOrg();
    await expect(createApiToken(agent(s, { agentLabel: "x".repeat(81) }))).rejects.toMatchObject({ code: "VALIDATION" });
    await expect(createApiToken(agent(s, { agentLabel: "x".repeat(80) }))).resolves.toBeTruthy();
    await expect(db.execute(sql`INSERT INTO api_tokens (name, token_hash, user_id, kind, scopes, agent_label)
      VALUES ('x', 'hlong', ${s.manager.id}, 'agent', ARRAY['analytics:read'], ${"y".repeat(81)})`)).rejects.toThrow();
  });

  it("gives an agent token a 90 day expiry by default and honours an explicit one", async () => {
    const s = await seedOrg();
    const day = 86_400_000;
    await createApiToken(agent(s));
    const [dflt] = await db.select().from(apiTokens);
    expect(dflt.expiresAt!.getTime() - Date.now()).toBeGreaterThan(89 * day);
    expect(dflt.expiresAt!.getTime() - Date.now()).toBeLessThan(91 * day);
    const soon = new Date(Date.now() + 5 * day).toISOString();
    await createApiToken(agent(s, { name: "b", expiresAt: soon }));
    const rows = await db.select().from(apiTokens).where(eq(apiTokens.name, "b"));
    expect(rows[0].expiresAt!.toISOString()).toBe(soon);
  });

  it("rejects an expiry in the past or not a date", async () => {
    const s = await seedOrg();
    await expect(createApiToken(agent(s, { expiresAt: new Date(Date.now() - 1000).toISOString() }))).rejects.toMatchObject({ code: "VALIDATION" });
    await expect(createApiToken(agent(s, { expiresAt: "tomorrow-ish" }))).rejects.toMatchObject({ code: "VALIDATION" });
  });

  it("an expired token no longer resolves", async () => {
    const s = await seedOrg();
    const { plaintext, id } = await createApiToken(agent(s));
    expect(await verifyApiToken(plaintext)).not.toBeNull();
    await db.update(apiTokens).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(apiTokens.id, id));
    expect(await verifyApiToken(plaintext)).toBeNull();
  });

  it("jobs:run is for user tokens owned by an ADMIN only", async () => {
    const s = await seedOrg();
    await expect(createApiToken(agent(s, { scopes: ["jobs:run"] }))).rejects.toMatchObject({ code: "VALIDATION" });
    await expect(createApiToken({ name: "cron", userId: s.manager.id, scopes: ["jobs:run"] })).rejects.toMatchObject({ code: "VALIDATION" });
    const [admin] = await db.insert(users).values({ name: "A", email: "a@hex.test", role: "ADMIN" }).returning();
    await expect(createApiToken({ name: "cron", userId: admin.id, scopes: ["jobs:run"] })).resolves.toBeTruthy();
    await expect(db.execute(sql`INSERT INTO api_tokens (name, token_hash, user_id, kind, scopes, agent_label)
      VALUES ('x', 'hjobs', ${admin.id}, 'agent', ARRAY['jobs:run'], 'a')`)).rejects.toThrow();
  });

  it.each(["receipts:write", "invoices:write", "master-data:write"])(
    "a token with auto-approve limits may not also hold %s (segregation of duties)",
    async (scope) => {
      const s = await seedOrg();
      const limits = { limitMinor: 100, dailyLimitMinor: 200, currency: "EUR" };
      const err = await createApiToken(agent(s, { scopes: ["requisitions:write", scope], autoApprove: limits })).catch((e) => e);
      expect(err).toMatchObject({ code: "VALIDATION" });
      expect(err.message).toContain(scope);
      await expect(db.execute(sql`INSERT INTO api_tokens (name, token_hash, user_id, kind, scopes, agent_label, auto_approve_limit_minor, auto_approve_daily_limit_minor, auto_approve_currency)
        VALUES ('x', 'hseg', ${s.manager.id}, 'agent', ARRAY['requisitions:write', ${scope}], 'a', 100, 200, 'EUR')`)).rejects.toThrow();
      await expect(createApiToken(agent(s, { name: "nolimits", scopes: ["requisitions:write", scope] }))).resolves.toBeTruthy();
    },
  );

  it("a row with no scopes (column default) has none: fail closed", async () => {
    const s = await seedOrg();
    await db.execute(sql`INSERT INTO api_tokens (name, token_hash, user_id) VALUES ('raw', 'h1', ${s.manager.id})`);
    const [row] = await db.select().from(apiTokens);
    expect(row.scopes).toEqual([]);
  });

  it("stores an agent token with scopes, label and limits", async () => {
    const s = await seedOrg();
    const { plaintext } = await createApiToken(
      agent(s, { autoApprove: { limitMinor: 10_000, dailyLimitMinor: 30_000, currency: "EUR" } }),
    );
    expect((await verifyApiToken(plaintext))!.token).toMatchObject({
      kind: "agent", agentLabel: "Buyer Bot", scopes: ["requisitions:read", "requisitions:write"],
      limits: { limitMinor: 10_000, dailyLimitMinor: 30_000, currency: "EUR" },
    });
  });

  it.each([
    ["unknown scope", { scopes: ["requisitions:read", "everything"] }],
    ["legacy marker as input", { scopes: ["legacy:full"] }],
    ["no scopes", { scopes: [] }],
    ["non-array scopes", { scopes: "requisitions:read" }],
    ["missing label", { agentLabel: " " }],
    ["negative limit", { autoApprove: { limitMinor: -1, dailyLimitMinor: 10, currency: "EUR" } }],
    ["zero limit", { autoApprove: { limitMinor: 0, dailyLimitMinor: 10, currency: "EUR" } }],
    ["daily below per-order", { autoApprove: { limitMinor: 100, dailyLimitMinor: 99, currency: "EUR" } }],
    ["fractional limit", { autoApprove: { limitMinor: 1.5, dailyLimitMinor: 10, currency: "EUR" } }],
    ["limit above integer range", { autoApprove: { limitMinor: 1, dailyLimitMinor: 2_147_483_648, currency: "EUR" } }],
    ["missing currency", { autoApprove: { limitMinor: 1, dailyLimitMinor: 2 } }],
    ["unsupported currency", { autoApprove: { limitMinor: 1, dailyLimitMinor: 2, currency: "XXX" } }],
  ])("rejects an agent token with %s", async (_n, patch) => {
    const s = await seedOrg();
    await expect(createApiToken(agent(s, patch as never))).rejects.toMatchObject({ code: "VALIDATION" });
  });

  it("rejects limits and agent fields on a non-agent token", async () => {
    const s = await seedOrg();
    const limits = { limitMinor: 1, dailyLimitMinor: 2, currency: "EUR" };
    await expect(createApiToken({ name: "u", userId: s.manager.id, autoApprove: limits })).rejects.toMatchObject({ code: "VALIDATION" });
    await expect(createApiToken({ name: "u", userId: s.manager.id, agentLabel: "x" })).rejects.toMatchObject({ code: "VALIDATION" });
  });

  it("lets a user token carry explicit scopes", async () => {
    const s = await seedOrg();
    const { plaintext } = await createApiToken({ name: "ro", userId: s.manager.id, scopes: ["analytics:read"] });
    expect((await verifyApiToken(plaintext))!.token.scopes).toEqual(["analytics:read"]);
  });

  it("the database refuses agent rows the service would refuse", async () => {
    const s = await seedOrg();
    await expect(db.execute(sql`INSERT INTO api_tokens (name, token_hash, user_id, kind, scopes, agent_label)
      VALUES ('x', 'h2', ${s.manager.id}, 'agent', ARRAY['legacy:full'], 'a')`)).rejects.toThrow();
    await expect(db.execute(sql`INSERT INTO api_tokens (name, token_hash, user_id, auto_approve_limit_minor)
      VALUES ('x', 'h3', ${s.manager.id}, 100)`)).rejects.toThrow();
    await expect(db.execute(sql`INSERT INTO api_tokens (name, token_hash, user_id, kind, scopes, agent_label, auto_approve_limit_minor, auto_approve_daily_limit_minor, auto_approve_currency)
      VALUES ('x', 'h4', ${s.manager.id}, 'agent', ARRAY['analytics:read'], 'a', 100, 50, 'EUR')`)).rejects.toThrow();
  });
});

afterAll(async () => {
  await pool.end();
});
