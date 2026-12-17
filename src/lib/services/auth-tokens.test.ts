import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { eq } from "drizzle-orm";
import { db, pool } from "@/lib/db";
import { users } from "@/lib/db/schema";
import { authTokens } from "@/lib/db/schema/auth-tokens";
import { truncateAll } from "@/lib/testing/seed";
import { hashAuthToken, issueAuthToken, parsePassword, redeemAuthToken } from "./auth-tokens";

async function mkUser() {
  const [u] = await db.insert(users).values({ name: "U", email: `u-${crypto.randomUUID()}@hex.test` }).returning();
  return u;
}

const redeem = (token: string, purpose: "PASSWORD_RESET" | "INVITATION" = "PASSWORD_RESET") =>
  db.transaction((tx) => redeemAuthToken(tx, token, purpose));

beforeEach(async () => {
  await truncateAll();
});

afterAll(async () => {
  await pool.end();
});

describe("auth tokens", () => {
  it("stores only the SHA-256 of a 32 byte base64url token", async () => {
    const user = await mkUser();
    const { token } = await issueAuthToken(db, user.id, "PASSWORD_RESET");
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const [row] = await db.select().from(authTokens);
    expect(row.tokenHash).toBe(hashAuthToken(token));
    expect(JSON.stringify(row)).not.toContain(token);
  });

  it("gives a reset 60 minutes and an invitation 7 days", async () => {
    const user = await mkUser();
    const reset = await issueAuthToken(db, user.id, "PASSWORD_RESET");
    const invite = await issueAuthToken(db, user.id, "INVITATION");
    expect(reset.expiresAt.getTime() - Date.now()).toBeGreaterThan(59 * 60_000);
    expect(reset.expiresAt.getTime() - Date.now()).toBeLessThanOrEqual(60 * 60_000);
    expect(invite.expiresAt.getTime() - Date.now()).toBeGreaterThan(6.99 * 24 * 3600_000);
    expect(invite.expiresAt.getTime() - Date.now()).toBeLessThanOrEqual(7 * 24 * 3600_000);
  });

  it("a token works once", async () => {
    const user = await mkUser();
    const { token } = await issueAuthToken(db, user.id, "PASSWORD_RESET");
    expect(await redeem(token)).toBe(user.id);
    expect(await redeem(token)).toBeNull();
  });

  it("an expired token is refused", async () => {
    const user = await mkUser();
    const { token } = await issueAuthToken(db, user.id, "PASSWORD_RESET");
    await db.update(authTokens).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(authTokens.userId, user.id));
    expect(await redeem(token)).toBeNull();
  });

  it("two redeems of one token at the same time: exactly one succeeds", async () => {
    const user = await mkUser();
    const { token } = await issueAuthToken(db, user.id, "PASSWORD_RESET");
    const results = await Promise.all(Array.from({ length: 8 }, () => redeem(token)));
    expect(results.filter((r) => r === user.id)).toHaveLength(1);
    expect(results.filter((r) => r === null)).toHaveLength(7);
  });

  it("refuses a token for the other purpose, an unknown token and a non-string", async () => {
    const user = await mkUser();
    const { token } = await issueAuthToken(db, user.id, "INVITATION");
    expect(await redeem(token, "PASSWORD_RESET")).toBeNull();
    expect(await redeem("nope")).toBeNull();
    expect(await redeem(undefined as unknown as string)).toBeNull();
    expect(await redeem(token, "INVITATION")).toBe(user.id);
  });

  it("a new token invalidates the older one", async () => {
    const user = await mkUser();
    const first = await issueAuthToken(db, user.id, "PASSWORD_RESET");
    const second = await issueAuthToken(db, user.id, "PASSWORD_RESET");
    expect(await redeem(first.token)).toBeNull();
    expect(await redeem(second.token)).toBe(user.id);
  });

  it("a new reset token leaves an invitation of the same user alone", async () => {
    const user = await mkUser();
    const invite = await issueAuthToken(db, user.id, "INVITATION");
    await issueAuthToken(db, user.id, "PASSWORD_RESET");
    expect(await redeem(invite.token, "INVITATION")).toBe(user.id);
  });

  it("deletes rows that expired more than 30 days ago when a token is issued", async () => {
    const user = await mkUser();
    const old = await issueAuthToken(db, user.id, "PASSWORD_RESET");
    const recent = await issueAuthToken(db, user.id, "PASSWORD_RESET");
    await db.update(authTokens).set({ expiresAt: new Date(Date.now() - 31 * 24 * 3600_000) }).where(eq(authTokens.tokenHash, hashAuthToken(old.token)));
    await db.update(authTokens).set({ expiresAt: new Date(Date.now() - 29 * 24 * 3600_000) }).where(eq(authTokens.tokenHash, hashAuthToken(recent.token)));
    await issueAuthToken(db, user.id, "PASSWORD_RESET");
    const hashes = (await db.select().from(authTokens)).map((r) => r.tokenHash);
    expect(hashes).not.toContain(hashAuthToken(old.token));
    expect(hashes).toContain(hashAuthToken(recent.token));
  });
});

describe("parsePassword", () => {
  it("takes 8 to 200 characters and nothing else", () => {
    expect(parsePassword("12345678")).toBe("12345678");
    expect(parsePassword("x".repeat(200))).toHaveLength(200);
    for (const bad of ["1234567", "x".repeat(201), "", undefined, null, 12345678]) {
      expect(() => parsePassword(bad)).toThrow(/Password must be/);
    }
  });
});
