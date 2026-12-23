import net from "node:net";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { db, pool } from "@/lib/db";
import { auditEvents, users } from "@/lib/db/schema";
import { truncateAll } from "@/lib/testing/seed";
import { register } from "@/instrumentation";
import { login } from "./auth";
import { createFirstAdmin, startFirstAdmin } from "./first-admin";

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

  it("creates none when every user is deactivated", async () => {
    await db.insert(users).values({ name: "R", email: "r@hex.test", role: "ADMIN", deactivatedAt: new Date() });
    await createFirstAdmin(env);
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

describe("startFirstAdmin", () => {
  const realUrl = process.env.DATABASE_URL;
  const lines = (spy: { mock: { calls: unknown[][] } }) => spy.mock.calls.map((call) => String(call[0]));
  const listen = (server: net.Server) =>
    new Promise<string>((resolve) =>
      server.listen(0, "127.0.0.1", () => {
        const url = new URL(realUrl!);
        url.hostname = "127.0.0.1";
        url.port = String((server.address() as net.AddressInfo).port);
        resolve(url.href);
      }),
    );

  it("retries a refused connection until the account exists and logs the code once", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const server = net.createServer();
    const closed = await listen(server);
    await new Promise((resolve) => server.close(resolve));
    let attempts = 0;
    const flaky = { ...env, get DATABASE_URL() { return ++attempts > 3 ? realUrl : closed; } };
    await startFirstAdmin(flaky, { retryMs: 10 });
    expect(attempts).toBe(4);
    expect(await all()).toHaveLength(1);
    expect(lines(errors)).toHaveLength(1);
    expect(lines(errors)[0]).toContain("ECONNREFUSED");
    expect(lines(errors)[0]).not.toContain(PASSWORD);
  });

  it("gives up on a silent database after the time limit and holds one connection at a time", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    let open = 0;
    let most = 0;
    const server = net.createServer((socket) => {
      most = Math.max(most, ++open);
      socket.on("error", () => {}).on("close", () => open--).resume();
    });
    const silent = await listen(server);
    let attempts = 0;
    const flaky = { ...env, get DATABASE_URL() { return ++attempts > 3 ? realUrl : silent; } };
    await startFirstAdmin(flaky, { retryMs: 50, timeoutMs: 100 });
    server.close();
    expect(await all()).toHaveLength(1);
    expect(most).toBe(1);
    expect(lines(errors)).toHaveLength(1);
  });

  it("does not retry a value the user has to correct", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    await startFirstAdmin({ ...env, HEXPROCURE_FIRST_ADMIN_PASSWORD: "short" }, { retryMs: 10 });
    expect(await all()).toHaveLength(0);
    expect(lines(errors)).toEqual([expect.stringContaining("Password must be at least 8 characters")]);
  });
});

describe("instrumentation first admin", () => {
  beforeEach(() => {
    vi.stubEnv("NEXT_RUNTIME", "nodejs");
    vi.stubEnv("INTEGRATION_DISPATCH_INTERVAL_MS", "");
    vi.stubEnv("S3_BUCKET", "");
    for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
  });

  it("creates the ADMIN at startup with the dispatch scheduler off", async () => {
    await register();
    await vi.waitFor(async () => expect(await all()).toHaveLength(1), 10_000);
  });

  it("does not wait for the first ADMIN step", async () => {
    const holder = await pool.connect();
    try {
      await holder.query("SELECT pg_advisory_lock(hashtext('first_admin'))");
      await register();
      expect(await all()).toHaveLength(0);
    } finally {
      await holder.query("SELECT pg_advisory_unlock(hashtext('first_admin'))");
      holder.release();
    }
    await vi.waitFor(async () => expect(await all()).toHaveLength(1), 10_000);
  });
});
