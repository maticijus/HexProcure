import { describe, it, expect, beforeEach, afterAll, afterEach, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { db, pool } from "@/lib/db";
import { auditEvents, sessions, users } from "@/lib/db/schema";
import { authTokens } from "@/lib/db/schema/auth-tokens";
import { hashPassword } from "@/lib/auth";
import { truncateAll } from "@/lib/testing/seed";
import { createApiToken, verifyApiToken } from "./api-tokens";
import { login } from "./auth";
import { isSessionLive, startSession } from "./sessions";
import { acceptInvitation, appBaseOrigin, confirmPasswordReset, requestPasswordReset, sendInvitation } from "./auth-tokens-flows";

type Mail = { to: string[]; subject: string; text: string };
const sent: Mail[] = [];
const transport = async (m: Mail) => {
  sent.push(m);
};
const tokenOf = (mail: Mail) => /#token=([A-Za-z0-9_-]+)/.exec(mail.text)![1];
const fails = (p: Promise<unknown>) => p.then(() => null, (e: { code: string; message: string }) => e);

async function mkUser(over: Partial<typeof users.$inferInsert> = {}) {
  const [u] = await db
    .insert(users)
    .values({ name: "U", email: `u-${crypto.randomUUID()}@hex.test`, passwordHash: hashPassword("old-password"), ...over })
    .returning();
  return u;
}

beforeEach(async () => {
  await truncateAll();
  sent.length = 0;
  vi.stubEnv("APP_BASE_URL", "https://procure.example.com");
});
afterEach(() => vi.unstubAllEnvs());
afterAll(async () => {
  await pool.end();
});

describe("appBaseOrigin", () => {
  it("returns the origin of a valid http or https URL and null otherwise", () => {
    expect(appBaseOrigin()).toBe("https://procure.example.com");
    vi.stubEnv("APP_BASE_URL", "http://localhost:3000/some/path?x=1");
    expect(appBaseOrigin()).toBe("http://localhost:3000");
    for (const bad of ["", "not a url", "ftp://x.example.com", "javascript:alert(1)"]) {
      vi.stubEnv("APP_BASE_URL", bad);
      expect(appBaseOrigin(), bad).toBeNull();
    }
  });
});

describe("requestPasswordReset", () => {
  it("mails a reset link built from APP_BASE_URL for an active user with a password", async () => {
    const user = await mkUser();
    await requestPasswordReset(user.email.toUpperCase(), transport);
    expect(sent).toHaveLength(1);
    expect(sent[0].to).toEqual([user.email]);
    expect(sent[0].text).toContain("https://procure.example.com/reset-password#token=");
    expect(sent[0].text).not.toContain("?token");
  });

  it("does nothing for a user without a password, a deactivated user and a non-string email", async () => {
    const invited = await mkUser({ passwordHash: null });
    const off = await mkUser({ deactivatedAt: new Date() });
    for (const email of [invited.email, off.email, 42, null, undefined, "x".repeat(500)]) await requestPasswordReset(email, transport);
    expect(sent).toHaveLength(0);
    expect(await db.select().from(authTokens)).toHaveLength(0);
  });

  it("parallel reset requests for one user stay within the cap of 3 mails", async () => {
    const user = await mkUser();
    await Promise.all(Array.from({ length: 8 }, () => requestPasswordReset(user.email, transport)));
    expect(sent).toHaveLength(3);
    expect(await db.select().from(authTokens).where(eq(authTokens.userId, user.id))).toHaveLength(3);
  });

  it("counts used tokens too: a new token does not reset the hourly cap", async () => {
    const user = await mkUser();
    for (let i = 0; i < 5; i++) await requestPasswordReset(user.email, transport);
    expect(sent).toHaveLength(3);
    await db.update(authTokens).set({ createdAt: new Date(Date.now() - 61 * 60_000) }).where(eq(authTokens.userId, user.id));
    await requestPasswordReset(user.email, transport);
    expect(sent).toHaveLength(4);
  });

  it("logs one fixed line without the address when mail or APP_BASE_URL is missing", async () => {
    const user = await mkUser();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await requestPasswordReset(user.email, null);
    vi.stubEnv("APP_BASE_URL", "");
    await requestPasswordReset(user.email, transport);
    expect(sent).toHaveLength(0);
    expect(await db.select().from(authTokens)).toHaveLength(0);
    expect(warn).toHaveBeenCalledTimes(2);
    expect(warn.mock.calls[0]).toEqual(warn.mock.calls[1]);
    expect(JSON.stringify(warn.mock.calls)).not.toContain(user.email);
    warn.mockRestore();
  });

  it("swallows a mail failure and logs a fixed line only", async () => {
    const user = await mkUser();
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    await requestPasswordReset(user.email, async (m) => {
      throw new Error(`smtp down for ${m.to[0]} ${m.text}`);
    });
    expect(error).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(error.mock.calls)).not.toMatch(/hex\.test|token/);
    error.mockRestore();
  });
});

describe("confirmPasswordReset", () => {
  it("sets the password, writes the audit event and answers one error for a used, unknown or expired token", async () => {
    const user = await mkUser();
    await requestPasswordReset(user.email, transport);
    const token = tokenOf(sent[0]);
    await confirmPasswordReset({ token, password: "brand-new-pass" });
    expect(await login(user.email, "brand-new-pass")).toBeTruthy();
    const [event] = await db.select().from(auditEvents).where(eq(auditEvents.action, "PASSWORD_RESET_COMPLETED"));
    expect(event).toMatchObject({ entityType: "user", entityId: user.id, actorUserId: user.id });
    expect(JSON.stringify(event.payload)).not.toContain(token);

    await db.update(authTokens).set({ expiresAt: new Date(Date.now() - 1000) });
    const messages = new Set<string>();
    for (const t of [token, "unknown-token", "", undefined]) {
      const err = await fails(confirmPasswordReset({ token: t, password: "another-pass-1" }));
      expect(err?.code).toBe("VALIDATION");
      messages.add(err!.message);
    }
    expect(messages.size).toBe(1);
  });

  it("a reset revokes every session of the user", async () => {
    const user = await mkUser();
    const other = await mkUser();
    const a = await startSession(user.id);
    const b = await startSession(user.id);
    const c = await startSession(other.id);
    const apiToken = await createApiToken({ name: "agent", userId: user.id, scopes: ["requisitions:read"] });
    await requestPasswordReset(user.email, transport);
    await confirmPasswordReset({ token: tokenOf(sent[0]), password: "brand-new-pass" });
    expect(await isSessionLive(a)).toBe(false);
    expect(await isSessionLive(b)).toBe(false);
    expect(await isSessionLive(c)).toBe(true);
    expect(await verifyApiToken(apiToken.plaintext)).toBeTruthy(); // API tokens survive a reset (Gate A)
    expect(await db.select().from(sessions).where(and(eq(sessions.userId, user.id)))).toHaveLength(2);
  });

  it("keeps the token when the password is bad, and refuses a deactivated user", async () => {
    const user = await mkUser();
    await requestPasswordReset(user.email, transport);
    const token = tokenOf(sent[0]);
    expect((await fails(confirmPasswordReset({ token, password: "short" })))?.message).toMatch(/at least 8/);
    expect((await fails(confirmPasswordReset({ token, password: "x".repeat(201) })))?.message).toMatch(/at most 200/);
    await db.update(users).set({ deactivatedAt: new Date() }).where(eq(users.id, user.id));
    expect((await fails(confirmPasswordReset({ token, password: "brand-new-pass" })))?.message).toMatch(/invalid or has expired/);
    await db.update(users).set({ deactivatedAt: null }).where(eq(users.id, user.id));
    await confirmPasswordReset({ token, password: "brand-new-pass" });
  });
});

describe("invitations", () => {
  const admin = (id: string) => ({ id, role: "ADMIN" });

  it("an invitation is refused for a user who has a password", async () => {
    const ada = await mkUser({ role: "ADMIN" });
    const has = await mkUser();
    const err = await fails(sendInvitation(admin(ada.id), has.id, transport));
    expect(err?.code).toBe("INVALID_STATE");
    expect(sent).toHaveLength(0);
    expect(await db.select().from(authTokens)).toHaveLength(0);
  });

  it("refuses non-admins, unknown users, deactivated users and a missing mail setup", async () => {
    const ada = await mkUser({ role: "ADMIN" });
    const bob = await mkUser({ role: "MANAGER" });
    const pending = await mkUser({ passwordHash: null });
    const off = await mkUser({ passwordHash: null, deactivatedAt: new Date() });
    expect((await fails(sendInvitation({ id: bob.id, role: "MANAGER" }, pending.id, transport)))?.code).toBe("FORBIDDEN");
    expect((await fails(sendInvitation(admin(ada.id), crypto.randomUUID(), transport)))?.code).toBe("NOT_FOUND");
    expect((await fails(sendInvitation(admin(ada.id), off.id, transport)))?.code).toBe("INVALID_STATE");
    expect((await fails(sendInvitation(admin(ada.id), pending.id, null)))?.message).toBe("Mail is not configured");
    vi.stubEnv("APP_BASE_URL", "");
    expect((await fails(sendInvitation(admin(ada.id), pending.id, transport)))?.message).toBe("Mail is not configured");
    expect(await db.select().from(authTokens)).toHaveLength(0);
  });

  it("mails a link, audits USER_INVITED, and a resend invalidates the first link", async () => {
    const ada = await mkUser({ role: "ADMIN" });
    const pending = await mkUser({ passwordHash: null });
    await sendInvitation(admin(ada.id), pending.id, transport);
    await sendInvitation(admin(ada.id), pending.id, transport);
    expect(sent[0].text).toContain("https://procure.example.com/accept-invite#token=");
    const events = await db.select().from(auditEvents).where(eq(auditEvents.action, "USER_INVITED"));
    expect(events).toHaveLength(2);
    expect(events[0]).toMatchObject({ entityId: pending.id, actorUserId: ada.id });
    expect(JSON.stringify(events)).not.toContain(tokenOf(sent[0]));
    expect((await fails(acceptInvitation({ token: tokenOf(sent[0]), password: "my-new-password" })))?.code).toBe("VALIDATION");
    await acceptInvitation({ token: tokenOf(sent[1]), password: "my-new-password" });
  });

  it("accepting an invitation lets the user sign in, once", async () => {
    const ada = await mkUser({ role: "ADMIN" });
    const pending = await mkUser({ passwordHash: null });
    await sendInvitation(admin(ada.id), pending.id, transport);
    const token = tokenOf(sent[0]);
    expect((await fails(login(pending.email, "my-new-password")))?.code).toBe("FORBIDDEN");
    await acceptInvitation({ token, password: "my-new-password" });
    expect(await login(pending.email, "my-new-password")).toBeTruthy();
    expect((await db.select().from(auditEvents).where(eq(auditEvents.action, "INVITATION_ACCEPTED")))[0]).toMatchObject({ entityId: pending.id, actorUserId: pending.id });
    expect((await fails(acceptInvitation({ token, password: "second-password" })))?.code).toBe("VALIDATION");
  });

  it("does not let an invitation overwrite an existing password, and a reset token is no invitation", async () => {
    const ada = await mkUser({ role: "ADMIN" });
    const pending = await mkUser({ passwordHash: null });
    await sendInvitation(admin(ada.id), pending.id, transport);
    await db.update(users).set({ passwordHash: hashPassword("set-elsewhere") }).where(eq(users.id, pending.id));
    expect((await fails(acceptInvitation({ token: tokenOf(sent[0]), password: "overwrite-attempt" })))?.code).toBe("VALIDATION");
    expect(await login(pending.email, "set-elsewhere")).toBeTruthy();
    await requestPasswordReset(pending.email, transport);
    expect((await fails(acceptInvitation({ token: tokenOf(sent[1]), password: "overwrite-attempt" })))?.code).toBe("VALIDATION");
  });

  it("voids the token when the mail cannot be sent", async () => {
    const ada = await mkUser({ role: "ADMIN" });
    const pending = await mkUser({ passwordHash: null });
    const err = await fails(
      sendInvitation(admin(ada.id), pending.id, async () => {
        throw new Error("smtp down");
      }),
    );
    expect(err?.message).toBe("Invitation mail could not be sent");
    const [row] = await db.select().from(authTokens);
    expect(row.usedAt).not.toBeNull();
  });
});
