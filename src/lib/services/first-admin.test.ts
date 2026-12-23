import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { db, pool } from "@/lib/db";
import { auditEvents, users } from "@/lib/db/schema";
import { truncateAll } from "@/lib/testing/seed";
import { register } from "@/instrumentation";
import { login } from "./auth";
import { createFirstAdmin } from "./first-admin";

const EMAIL = "Owner@Hex.Test";
const PASSWORD = "first-admin-pass-1";
const env = { HEXPROCURE_FIRST_ADMIN_EMAIL: EMAIL, HEXPROCURE_FIRST_ADMIN_PASSWORD: PASSWORD };
const all = () => db.select().from(users);
let logs: ReturnType<typeof vi.spyOn>;

beforeEach(async () => {
  await truncateAll();
  logs = vi.spyOn(console, "log").mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

afterAll(async () => {
  await pool.end();
});

describe("createFirstAdmin", () => {
  it("creates one ADMIN on an empty table, audits it and logs one line without the password", async () => {
    await createFirstAdmin(env);
    const rows = await all();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ email: "owner@hex.test", role: "ADMIN", deactivatedAt: null });
    expect(await login("owner@hex.test", PASSWORD)).toBeTruthy();
    const [event] = await db.select().from(auditEvents).where(eq(auditEvents.action, "USER_CREATED"));
    expect(event).toMatchObject({ entityId: rows[0].id, actorUserId: null });
    expect(logs).toHaveBeenCalledTimes(1);
    expect(JSON.stringify([logs.mock.calls, event.payload])).not.toContain(PASSWORD);
  });

  it("creates none on a second start", async () => {
    await createFirstAdmin(env);
    await createFirstAdmin({ ...env, HEXPROCURE_FIRST_ADMIN_EMAIL: "other@hex.test" });
    expect(await all()).toHaveLength(1);
  });

  it("does nothing when any user exists, even with a weak password left in the environment", async () => {
    await db.insert(users).values({ name: "R", email: "r@hex.test", role: "REQUESTER" });
    await createFirstAdmin({ ...env, HEXPROCURE_FIRST_ADMIN_PASSWORD: "short" });
    expect(await all()).toHaveLength(1);
  });

  it("creates one when two nodes start at once", async () => {
    await Promise.all([createFirstAdmin(env), createFirstAdmin({ ...env, HEXPROCURE_FIRST_ADMIN_EMAIL: "b@hex.test" })]);
    expect(await all()).toHaveLength(1);
  });

  it.each(Object.keys(env))("creates none when %s is missing", async (name) => {
    await createFirstAdmin({ ...env, [name]: "" });
    expect(await all()).toHaveLength(0);
  });

  it("refuses a weak password as the user page does", async () => {
    await expect(createFirstAdmin({ ...env, HEXPROCURE_FIRST_ADMIN_PASSWORD: "short" })).rejects.toMatchObject({
      code: "VALIDATION",
      message: "Password must be at least 8 characters",
    });
    expect(await all()).toHaveLength(0);
  });

  it("refuses an invalid email", async () => {
    await expect(createFirstAdmin({ ...env, HEXPROCURE_FIRST_ADMIN_EMAIL: "nope" })).rejects.toMatchObject({ code: "VALIDATION" });
    expect(await all()).toHaveLength(0);
  });
});

describe("instrumentation first admin", () => {
  it("creates the ADMIN at startup with the dispatch scheduler off", async () => {
    vi.stubEnv("NEXT_RUNTIME", "nodejs");
    vi.stubEnv("INTEGRATION_DISPATCH_INTERVAL_MS", "");
    vi.stubEnv("S3_BUCKET", "");
    for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
    await register();
    expect(await all()).toHaveLength(1);
  });
});
