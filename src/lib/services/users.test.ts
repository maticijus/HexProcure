import { describe, it, expect, beforeEach, afterAll, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { db, pool } from "@/lib/db";
import { apiTokens, auditEvents, sessions, users } from "@/lib/db/schema";
import { truncateAll } from "@/lib/testing/seed";
import { hashPassword } from "@/lib/auth";
import { createApiToken, verifyApiToken } from "./api-tokens";
import { login } from "./auth";
import { isSessionLive, startSession } from "./sessions";
import { createUser, deactivateUser, listUsers, reactivateUser, updateUser } from "./users";

type Role = "REQUESTER" | "MANAGER" | "FINANCE" | "ADMIN";

async function mk(role: Role, name: string = role) {
  const [u] = await db
    .insert(users)
    .values({ name, email: `${name.toLowerCase()}-${crypto.randomUUID()}@hex.test`, role, passwordHash: hashPassword("password123") })
    .returning();
  return u;
}

const fails = (p: Promise<unknown>) => p.then(() => null, (e: { code: string; message: string }) => e);

beforeEach(async () => {
  await truncateAll();
});

afterAll(async () => {
  await pool.end();
});

describe("listUsers and createUser", () => {
  it("lists users without a password hash", async () => {
    await mk("ADMIN");
    await mk("MANAGER");
    const rows = await listUsers();
    expect(rows).toHaveLength(2);
    for (const row of rows) expect(Object.keys(row).sort()).toEqual(["deactivatedAt", "email", "hasPassword", "id", "name", "role"]);
  });

  it("creates a user who can log in, lowercases the email and audits without secrets", async () => {
    const admin = await mk("ADMIN");
    const created = await createUser(admin, { name: " Mia ", email: "Mia@Hex.Test", role: "MANAGER", password: "initial-pass-1" });
    expect(created).toMatchObject({ name: "Mia", email: "mia@hex.test", role: "MANAGER", deactivatedAt: null });
    expect(created).not.toHaveProperty("passwordHash");
    expect(await login("mia@hex.test", "initial-pass-1")).toBeTruthy();
    const [event] = await db.select().from(auditEvents).where(eq(auditEvents.action, "USER_CREATED"));
    expect(event).toMatchObject({ entityType: "user", entityId: created.id, actorUserId: admin.id });
    expect(JSON.stringify(event.payload)).not.toMatch(/password|hash|initial-pass/i);
  });

  it("creates a user without a password, who cannot sign in until invited, and flags it as hasPassword false", async () => {
    const admin = await mk("ADMIN");
    for (const [i, password] of [undefined, null].entries()) {
      const created = await createUser(admin, { name: "P", email: `p${i}@hex.test`, role: "REQUESTER", password });
      expect(created.hasPassword).toBe(false);
      const [row] = await db.select().from(users).where(eq(users.id, created.id));
      expect(row.passwordHash).toBeNull();
      expect((await fails(login(created.email, "anything-long")))?.code).toBe("FORBIDDEN");
    }
    expect((await listUsers()).filter((u) => !u.hasPassword)).toHaveLength(2);
    const withPassword = await createUser(admin, { name: "Q", email: "q@hex.test", role: "REQUESTER", password: "longenough" });
    expect(withPassword.hasPassword).toBe(true);
  });

  it("refuses a password that is empty, too short or longer than 200 characters", async () => {
    const admin = await mk("ADMIN");
    for (const password of ["", "short", "x".repeat(201), 12345678]) {
      expect((await fails(createUser(admin, { name: "A", email: "a@hex.test", role: "REQUESTER", password })))?.code, String(password).slice(0, 5)).toBe("VALIDATION");
    }
  });

  it("applies the registerUser rules: valid email, 8 character password, unique email, known role", async () => {
    const admin = await mk("ADMIN");
    const ok = { name: "A", email: "a@hex.test", role: "REQUESTER", password: "longenough" };
    expect((await fails(createUser(admin, { ...ok, email: "nope" })))?.code).toBe("VALIDATION");
    expect((await fails(createUser(admin, { ...ok, password: "short" })))?.code).toBe("VALIDATION");
    expect((await fails(createUser(admin, { ...ok, role: "OWNER" })))?.code).toBe("VALIDATION");
    expect((await fails(createUser(admin, { ...ok, name: "  " })))?.code).toBe("VALIDATION");
    await createUser(admin, ok);
    expect((await fails(createUser(admin, { ...ok, email: "A@hex.test" })))?.code).toBe("INVALID_STATE");
  });

  it("refuses every non-ADMIN actor", async () => {
    for (const role of ["REQUESTER", "MANAGER", "FINANCE"] as const) {
      const actor = await mk(role);
      expect((await fails(createUser(actor, { name: "X", email: `${role}@x.test`, role: "REQUESTER", password: "longenough" })))?.code).toBe("FORBIDDEN");
      expect((await fails(updateUser(actor, actor.id, { name: "Y" })))?.code).toBe("FORBIDDEN");
    }
  });
});

describe("updateUser", () => {
  it("changes name and role and audits the role change", async () => {
    const admin = await mk("ADMIN");
    const target = await mk("REQUESTER");
    const updated = await updateUser(admin, target.id, { name: "New Name", role: "FINANCE" });
    expect(updated).toMatchObject({ name: "New Name", role: "FINANCE" });
    const [event] = await db.select().from(auditEvents).where(eq(auditEvents.action, "USER_ROLE_CHANGED"));
    expect(event.payload).toMatchObject({ from: "REQUESTER", to: "FINANCE" });
  });

  it("an admin cannot change their own role or deactivate themselves", async () => {
    const admin = await mk("ADMIN");
    await mk("ADMIN");
    expect((await fails(updateUser(admin, admin.id, { role: "MANAGER" })))?.code).toBe("INVALID_STATE");
    expect((await fails(deactivateUser(admin, admin.id)))?.code).toBe("INVALID_STATE");
    expect(await updateUser(admin, admin.id, { name: "Renamed" })).toMatchObject({ name: "Renamed", role: "ADMIN" });
  });

  it("an upper-case spelling of the actor's own id does not bypass the self check", async () => {
    const admin = await mk("ADMIN");
    await mk("ADMIN");
    expect((await fails(deactivateUser(admin, admin.id.toUpperCase())))?.code).toBe("INVALID_STATE");
    expect((await fails(updateUser(admin, admin.id.toUpperCase(), { role: "MANAGER" })))?.code).toBe("INVALID_STATE");
  });

  it("unknown id is NOT_FOUND", async () => {
    const admin = await mk("ADMIN");
    expect((await fails(updateUser(admin, crypto.randomUUID(), { name: "x" })))?.code).toBe("NOT_FOUND");
  });

  it("role change revokes sessions of that user only, in the same transaction", async () => {
    const admin = await mk("ADMIN");
    const target = await mk("MANAGER");
    const other = await mk("MANAGER");
    const targetToken = await startSession(target.id);
    const otherToken = await startSession(other.id);
    await updateUser(admin, target.id, { role: "REQUESTER" });
    expect(await isSessionLive(targetToken)).toBe(false);
    expect(await isSessionLive(otherToken)).toBe(true);
  });

  it("a name-only change keeps sessions", async () => {
    const admin = await mk("ADMIN");
    const target = await mk("MANAGER");
    const token = await startSession(target.id);
    await updateUser(admin, target.id, { name: "Same Role" });
    expect(await isSessionLive(token)).toBe(true);
  });
});

describe("deactivate and reactivate", () => {
  it("deactivation revokes sessions, audits, and a deactivated user cannot log in", async () => {
    const admin = await mk("ADMIN");
    const target = await mk("MANAGER");
    const token = await startSession(target.id);
    const done = await deactivateUser(admin, target.id);
    expect(done.deactivatedAt).toBeInstanceOf(Date);
    expect(await isSessionLive(token)).toBe(false);
    const live = await db.select().from(sessions).where(and(eq(sessions.userId, target.id)));
    expect(live.every((s) => s.revokedAt !== null)).toBe(true);
    expect(await db.select().from(auditEvents).where(eq(auditEvents.action, "USER_DEACTIVATED"))).toHaveLength(1);
    const err = await fails(login(target.email, "password123"));
    expect(err).toMatchObject({ code: "FORBIDDEN", message: "Invalid credentials" });
  });

  it("a session started before deactivation is rejected even if it was not revoked", async () => {
    const target = await mk("MANAGER");
    const token = await startSession(target.id);
    await db.update(users).set({ deactivatedAt: new Date() }).where(eq(users.id, target.id));
    expect(await isSessionLive(token)).toBe(false);
  });

  it("deactivated owner's token is rejected", async () => {
    const admin = await mk("ADMIN");
    const target = await mk("MANAGER");
    const { plaintext } = await createApiToken({ name: "t", userId: target.id, scopes: ["requisitions:read"] });
    expect(await verifyApiToken(plaintext)).not.toBeNull();
    await deactivateUser(admin, target.id);
    expect(await verifyApiToken(plaintext)).toBeNull();
    await reactivateUser(admin, target.id);
    expect(await verifyApiToken(plaintext)).not.toBeNull();
  });

  it("reactivation lets the user log in again and audits", async () => {
    const admin = await mk("ADMIN");
    const target = await mk("MANAGER");
    await deactivateUser(admin, target.id);
    const back = await reactivateUser(admin, target.id);
    expect(back.deactivatedAt).toBeNull();
    expect(await login(target.email, "password123")).toBeTruthy();
    expect(await db.select().from(auditEvents).where(eq(auditEvents.action, "USER_REACTIVATED"))).toHaveLength(1);
  });

  it("deactivating twice is a state conflict", async () => {
    const admin = await mk("ADMIN");
    const target = await mk("MANAGER");
    await deactivateUser(admin, target.id);
    expect((await fails(deactivateUser(admin, target.id)))?.code).toBe("INVALID_STATE");
    expect((await fails(reactivateUser(admin, admin.id)))?.code).toBe("INVALID_STATE");
  });

  it("a deactivated ADMIN actor is refused", async () => {
    const a = await mk("ADMIN");
    const b = await mk("ADMIN");
    const t = await mk("MANAGER");
    await deactivateUser(a, b.id);
    expect((await fails(deactivateUser(b, t.id)))?.code).toBe("FORBIDDEN");
  });
});

describe("last active ADMIN", () => {
  it("the last active ADMIN cannot be demoted or deactivated", async () => {
    const a = await mk("ADMIN");
    const b = await mk("ADMIN");
    await deactivateUser(a, b.id);
    // b still carries a stale ADMIN actor object, as a request in flight would
    const demote = await fails(updateUser(b, a.id, { role: "MANAGER" }));
    expect(demote).toMatchObject({ code: "INVALID_STATE" });
    expect(demote?.message).toMatch(/last active ADMIN/);
    expect((await fails(deactivateUser(b, a.id)))?.message).toMatch(/last active ADMIN/);
    const [row] = await db.select().from(users).where(eq(users.id, a.id));
    expect(row).toMatchObject({ role: "ADMIN", deactivatedAt: null });
  });

  it("a deactivated ADMIN does not count as an active one", async () => {
    const a = await mk("ADMIN");
    const b = await mk("ADMIN");
    await deactivateUser(a, b.id);
    const c = await mk("MANAGER");
    expect((await fails(updateUser(a, c.id, { role: "ADMIN" })))).toBeNull();
    expect(await updateUser(a, c.id, { role: "MANAGER" })).toMatchObject({ role: "MANAGER" });
  });

  it("concurrent mutual deactivation leaves exactly one active ADMIN", async () => {
    for (let round = 0; round < 5; round++) {
      await truncateAll();
      const a = await mk("ADMIN");
      const b = await mk("ADMIN");
      const results = await Promise.allSettled([deactivateUser(a, b.id), deactivateUser(b, a.id)]);
      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      const active = await db.select().from(users).where(eq(users.role, "ADMIN"));
      expect(active.filter((u) => u.deactivatedAt === null)).toHaveLength(1);
    }
  });

  it("concurrent mutual demotion leaves exactly one active ADMIN", async () => {
    const a = await mk("ADMIN");
    const b = await mk("ADMIN");
    const results = await Promise.allSettled([updateUser(a, b.id, { role: "MANAGER" }), updateUser(b, a.id, { role: "MANAGER" })]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const admins = await db.select().from(users).where(eq(users.role, "ADMIN"));
    expect(admins.filter((u) => u.deactivatedAt === null)).toHaveLength(1);
  });
});

describe("tokens an ADMIN minted for another owner", () => {
  const mint = (minter: { id: string }, owner: { id: string }) =>
    createApiToken({ name: "t", userId: owner.id, createdBy: minter.id, scopes: ["requisitions:read"] });

  it("deactivation revokes them in the same call and audits the count, but keeps the user's own tokens restorable", async () => {
    const admin = await mk("ADMIN");
    const leaver = await mk("ADMIN");
    const owner = await mk("MANAGER");
    const forOther = await mint(leaver, owner);
    const own = await createApiToken({ name: "own", userId: leaver.id, createdBy: leaver.id, scopes: ["requisitions:read"] });
    const byOtherAdmin = await mint(admin, owner);

    await deactivateUser(admin, leaver.id);

    expect(await verifyApiToken(forOther.plaintext)).toBeNull();
    expect(await verifyApiToken(byOtherAdmin.plaintext)).not.toBeNull();
    const [row] = await db.select().from(apiTokens).where(eq(apiTokens.id, forOther.id));
    expect(row.revokedAt).not.toBeNull();
    const [ownRow] = await db.select().from(apiTokens).where(eq(apiTokens.id, own.id));
    expect(ownRow.revokedAt).toBeNull();
    const [event] = await db.select().from(auditEvents).where(eq(auditEvents.action, "API_TOKENS_REVOKED"));
    expect(event).toMatchObject({ entityId: leaver.id, actorUserId: admin.id });
    expect(event.payload).toMatchObject({ count: 1 });
  });

  it("demotion from ADMIN revokes them, a role change that keeps ADMIN does not", async () => {
    const admin = await mk("ADMIN");
    const other = await mk("ADMIN");
    const owner = await mk("MANAGER");
    const token = await mint(other, owner);
    await updateUser(admin, other.id, { name: "Renamed" });
    expect(await verifyApiToken(token.plaintext)).not.toBeNull();
    await updateUser(admin, other.id, { role: "FINANCE" });
    expect(await verifyApiToken(token.plaintext)).toBeNull();
  });
});

describe("no-op and name changes", () => {
  it("a PATCH that changes nothing returns the user and writes no audit row", async () => {
    const admin = await mk("ADMIN");
    const target = await mk("MANAGER", "Same");
    const result = await updateUser(admin, target.id, { role: "MANAGER", name: target.name });
    expect(result).toMatchObject({ id: target.id, role: "MANAGER", name: target.name });
    expect(await db.select().from(auditEvents)).toHaveLength(0);
  });

  it("a name change is audited with the old and new name", async () => {
    const admin = await mk("ADMIN");
    const target = await mk("MANAGER", "Before");
    await updateUser(admin, target.id, { name: "CFO" });
    const [event] = await db.select().from(auditEvents).where(eq(auditEvents.action, "USER_RENAMED"));
    expect(event).toMatchObject({ entityId: target.id, actorUserId: admin.id });
    expect(event.payload).toMatchObject({ from: "Before", to: "CFO" });
  });
});

describe("create errors never carry the password hash", () => {
  const ok = { name: "A", email: "a@hex.test", role: "REQUESTER", password: "longenough" };

  it("rejects an email with a control character or more than 254 characters before it reaches the database", async () => {
    const admin = await mk("ADMIN");
    expect((await fails(createUser(admin, { ...ok, email: "a@b.c\u0000d" })))?.code).toBe("VALIDATION");
    expect((await fails(createUser(admin, { ...ok, email: `${"a".repeat(250)}@hex.test` })))?.code).toBe("VALIDATION");
  });

  it("turns an unexpected database error into a message without the query parameters", async () => {
    const admin = await mk("ADMIN");
    const spy = vi.spyOn(db, "transaction").mockRejectedValueOnce(new Error('insert into "users" params: scrypt$secret-hash'));
    const err = await fails(createUser(admin, ok));
    spy.mockRestore();
    expect(err?.message).not.toMatch(/secret-hash|scrypt|params/);
  });
});
