import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { eq } from "drizzle-orm";
import { db, pool } from "@/lib/db";
import { users } from "@/lib/db/schema";
import { truncateAll } from "@/lib/testing/seed";
import { apiRequest, bearerRequest, idParams, sessionCookie } from "@/lib/testing/api";
import { legacyToken } from "@/lib/testing/tokens";
import { createApiToken } from "@/lib/services/api-tokens";
import { SESSION_COOKIE } from "@/lib/auth";
import { startSession } from "@/lib/services/sessions";
import { GET as list, POST as create } from "./route";
import { PATCH as patch } from "./[id]/route";

beforeEach(async () => {
  await truncateAll();
});

afterAll(async () => {
  await pool.end();
});

const body = { name: "Mia", email: "mia@hex.test", role: "MANAGER", password: "initial-pass-1" };

async function adminWithTokens() {
  const [admin] = await db.insert(users).values({ name: "Ada", email: "ada@hex.test", role: "ADMIN" }).returning();
  const cookie = `${SESSION_COOKIE}=${await startSession(admin.id)}`;
  const scoped = await createApiToken({ name: "s", userId: admin.id, scopes: ["requisitions:read"] });
  const legacy = await legacyToken(admin.id);
  return { admin, cookie, scoped: scoped.plaintext, legacy: legacy.plaintext };
}

describe("/api/v1/users", () => {
  it("lets an ADMIN session list, create and patch, and never returns a password hash", async () => {
    const admin = await sessionCookie("ADMIN");
    const created = await create(apiRequest(admin, "POST", body));
    expect(created.status).toBe(201);
    const user = await created.json();
    expect(user).toMatchObject({ name: "Mia", email: "mia@hex.test", role: "MANAGER", deactivatedAt: null });
    expect(JSON.stringify(user)).not.toMatch(/passwordHash|password_hash|initial-pass/);

    const listed = await (await list(apiRequest(admin))).json();
    expect(listed.users.map((u: { email: string }) => u.email)).toContain("mia@hex.test");
    expect(JSON.stringify(listed)).not.toMatch(/passwordHash|password_hash/);

    const patched = await patch(apiRequest(admin, "PATCH", { role: "FINANCE", name: "Mia F" }), idParams(user.id));
    expect(await patched.json()).toMatchObject({ role: "FINANCE", name: "Mia F" });
    const off = await patch(apiRequest(admin, "PATCH", { active: false }), idParams(user.id));
    expect((await off.json()).deactivatedAt).not.toBeNull();
    const on = await patch(apiRequest(admin, "PATCH", { active: true }), idParams(user.id));
    expect((await on.json()).deactivatedAt).toBeNull();
  });

  it("refuses non-ADMIN sessions and anonymous callers", async () => {
    for (const role of ["REQUESTER", "MANAGER", "FINANCE"] as const) {
      const cookie = await sessionCookie(role);
      expect((await list(apiRequest(cookie))).status).toBe(403);
      expect((await create(apiRequest(cookie, "POST", body))).status).toBe(403);
      expect((await patch(apiRequest(cookie, "PATCH", { name: "x" }), idParams(crypto.randomUUID()))).status).toBe(403);
    }
    expect((await list(apiRequest(null))).status).toBe(403);
  });

  it("a scoped Bearer token is refused on every route, even an ADMIN's", async () => {
    const { scoped, admin } = await adminWithTokens();
    expect((await list(bearerRequest(scoped, "GET", undefined, "http://x/api/v1/users"))).status).toBe(403);
    expect((await create(bearerRequest(scoped, "POST", body, "http://x/api/v1/users"))).status).toBe(403);
    expect((await patch(bearerRequest(scoped, "PATCH", { name: "x" }, `http://x/api/v1/users/${admin.id}`), idParams(admin.id))).status).toBe(403);
  });

  it("a legacy full-scope token is refused on every route, even an ADMIN's", async () => {
    const { legacy, admin } = await adminWithTokens();
    expect((await list(bearerRequest(legacy, "GET", undefined, "http://x/api/v1/users"))).status).toBe(403);
    const made = await create(bearerRequest(legacy, "POST", body, "http://x/api/v1/users"));
    expect(made.status).toBe(403);
    expect((await patch(bearerRequest(legacy, "PATCH", { name: "x" }, `http://x/api/v1/users/${admin.id}`), idParams(admin.id))).status).toBe(403);
    expect(await db.select().from(users).where(eq(users.email, "mia@hex.test"))).toHaveLength(0);
  });

  it("validates input: 400 for a bad body or id, 404 for an unknown user, 409 for a duplicate", async () => {
    const admin = await sessionCookie("ADMIN");
    expect((await create(apiRequest(admin, "POST", { ...body, role: "ROOT" }))).status).toBe(400);
    expect((await create(apiRequest(admin, "POST", "[]"))).status).toBe(400);
    await create(apiRequest(admin, "POST", body));
    expect((await create(apiRequest(admin, "POST", body))).status).toBe(409);
    expect((await patch(apiRequest(admin, "PATCH", { name: "x" }), idParams("nope"))).status).toBe(400);
    expect((await patch(apiRequest(admin, "PATCH", { name: "x" }), idParams(crypto.randomUUID()))).status).toBe(404);
    expect((await patch(apiRequest(admin, "PATCH", { role: 5 }), idParams(crypto.randomUUID()))).status).toBe(400);
    expect((await patch(apiRequest(admin, "PATCH", {}), idParams(crypto.randomUUID()))).status).toBe(400);
  });

  it("a PATCH that changes nothing answers 200, not 500", async () => {
    const admin = await sessionCookie("ADMIN");
    const user = await (await create(apiRequest(admin, "POST", body))).json();
    const res = await patch(apiRequest(admin, "PATCH", { role: "MANAGER" }), idParams(user.id));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ role: "MANAGER" });
  });

  it("a deactivated user's existing session is rejected on the API", async () => {
    const admin = await sessionCookie("ADMIN");
    const manager = await sessionCookie("MANAGER");
    const [row] = await db.select().from(users).where(eq(users.role, "MANAGER"));
    expect((await list(apiRequest(manager))).status).toBe(403);
    await patch(apiRequest(admin, "PATCH", { active: false }), idParams(row.id));
    const { getActor } = await import("@/lib/api/helpers");
    await expect(getActor(apiRequest(manager))).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});
