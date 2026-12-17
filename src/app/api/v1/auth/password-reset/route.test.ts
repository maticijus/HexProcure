import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from "vitest";
import { db, pool } from "@/lib/db";
import { users } from "@/lib/db/schema";
import { authTokens } from "@/lib/db/schema/auth-tokens";
import { hashPassword } from "@/lib/auth";
import { truncateAll } from "@/lib/testing/seed";
import { POST } from "./route";
import { POST as confirm } from "./confirm/route";

type Mail = { to: string[]; subject: string; text: string };
const h = vi.hoisted(() => ({
  later: [] as (() => unknown)[],
  sent: [] as Mail[],
  failMail: false,
}));

// `after` only works inside a Next request scope: collect the callbacks and run them by hand.
vi.mock("next/server", async (orig) => ({
  ...(await orig<typeof import("next/server")>()),
  after: (fn: () => unknown) => void h.later.push(fn),
}));
vi.mock("@/lib/services/po-document", () => ({
  defaultMailTransport: () =>
    process.env.SMTP_URL
      ? async (m: Mail) => {
          if (h.failMail) throw new Error(`smtp down: ${m.to[0]} ${m.text}`);
          h.sent.push(m);
        }
      : null,
}));

const ORIGIN = "https://procure.example.com";
const post = (body: unknown, headers: Record<string, string> = {}) =>
  POST(
    new Request(`${ORIGIN}/api/v1/auth/password-reset`, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
  );
const runAfter = async () => {
  for (const fn of h.later.splice(0)) await fn();
};
const tokenOf = (mail: Mail) => /#token=([A-Za-z0-9_-]+)/.exec(mail.text)![1];

async function mkUser(over: Partial<typeof users.$inferInsert> = {}) {
  const [u] = await db
    .insert(users)
    .values({ name: "U", email: `u-${crypto.randomUUID()}@hex.test`, passwordHash: hashPassword("old-password"), ...over })
    .returning();
  return u;
}

beforeEach(async () => {
  await truncateAll();
  h.later.length = 0;
  h.sent.length = 0;
  h.failMail = false;
  vi.stubEnv("SMTP_URL", "smtp://mail.invalid:25");
  vi.stubEnv("APP_BASE_URL", ORIGIN);
});
afterEach(() => vi.unstubAllEnvs());
afterAll(async () => {
  await pool.end();
});

describe("POST /api/v1/auth/password-reset", () => {
  it("answers 200 with the same body for a known, an unknown and a deactivated email", async () => {
    const known = await mkUser();
    const off = await mkUser({ deactivatedAt: new Date() });
    const answers = [];
    for (const email of [known.email, "nobody@hex.test", off.email]) {
      const res = await post({ email });
      answers.push({ status: res.status, body: await res.json(), type: res.headers.get("content-type") });
    }
    expect(answers[0]).toEqual({ status: 200, body: { ok: true }, type: expect.stringContaining("json") });
    expect(answers[1]).toEqual(answers[0]);
    expect(answers[2]).toEqual(answers[0]);
  });

  it("answers 200 and does nothing for a malformed body, and defers all work until after the response", async () => {
    const known = await mkUser();
    for (const body of ["not json", "[]", "null", { email: 5 }, {}]) {
      const res = await post(body);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ ok: true });
    }
    await runAfter();
    expect(h.sent).toHaveLength(0);
    await post({ email: known.email });
    expect(await db.select().from(authTokens)).toHaveLength(0);
    expect(h.sent).toHaveLength(0);
    await runAfter();
    expect(h.sent).toHaveLength(1);
  });

  it("sends no mail and creates no token for an unknown email", async () => {
    await post({ email: "nobody@hex.test" });
    await runAfter();
    expect(h.sent).toHaveLength(0);
    expect(await db.select().from(authTokens)).toHaveLength(0);
  });

  it("without SMTP_URL a reset request creates no token", async () => {
    vi.stubEnv("SMTP_URL", "");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const known = await mkUser();
    const res = await post({ email: known.email });
    await runAfter();
    expect(res.status).toBe(200);
    expect(h.sent).toHaveLength(0);
    expect(await db.select().from(authTokens)).toHaveLength(0);
    expect(JSON.stringify(warn.mock.calls)).not.toContain(known.email);
    warn.mockRestore();
  });

  it("stops after 3 reset mails per user in an hour, also from different client addresses", async () => {
    vi.stubEnv("TRUST_PROXY", "true");
    const known = await mkUser();
    for (let i = 0; i < 6; i++) {
      expect((await post({ email: known.email }, { "x-forwarded-for": `10.0.0.${i + 1}` })).status).toBe(200);
      await runAfter();
    }
    expect(h.sent).toHaveLength(3);
    expect(await db.select().from(authTokens)).toHaveLength(3);
  });

  it("the link origin comes from APP_BASE_URL and ignores Host and X-Forwarded-Host", async () => {
    const known = await mkUser();
    await post({ email: known.email }, { host: "evil.example.net", "x-forwarded-host": "evil.example.org", origin: "https://evil.example.io" });
    await runAfter();
    expect(h.sent[0].text).toContain(`${ORIGIN}/reset-password#token=`);
    expect(h.sent[0].text).not.toMatch(/evil/);
  });

  it("no console call receives the token or the link", async () => {
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => {}));
    const known = await mkUser();
    await post({ email: known.email });
    await runAfter();
    const token = tokenOf(h.sent[0]);
    await confirm(new Request(`${ORIGIN}/api/v1/auth/password-reset/confirm`, { method: "POST", body: JSON.stringify({ token: "bad", password: "brand-new-pass" }) }));
    h.failMail = true;
    await db.delete(authTokens);
    await post({ email: known.email });
    await runAfter();
    const logged = JSON.stringify(spies.flatMap((s) => s.mock.calls.map((c) => c.map(String))));
    expect(logged).not.toContain(token);
    expect(logged).not.toMatch(/reset-password|token=|hex\.test/);
    spies.forEach((s) => s.mockRestore());
  });
});

describe("POST /api/v1/auth/password-reset/confirm", () => {
  const confirmWith = (body: unknown) =>
    confirm(new Request(`${ORIGIN}/api/v1/auth/password-reset/confirm`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }));

  it("sets the password once and answers the same 400 text for a used or unknown token", async () => {
    const known = await mkUser();
    await post({ email: known.email });
    await runAfter();
    const token = tokenOf(h.sent[0]);
    expect((await confirmWith({ token, password: "brand-new-pass" })).status).toBe(200);
    const used = await confirmWith({ token, password: "brand-new-pass" });
    const unknown = await confirmWith({ token: "x".repeat(43), password: "brand-new-pass" });
    expect(used.status).toBe(400);
    expect(await used.json()).toEqual(await unknown.json());
  });

  it("answers 400 for a short password and a body that is not JSON", async () => {
    expect((await confirmWith({ token: "x", password: "short" })).status).toBe(400);
    expect((await confirm(new Request(`${ORIGIN}/x`, { method: "POST", body: "nope" }))).status).toBe(400);
  });
});
