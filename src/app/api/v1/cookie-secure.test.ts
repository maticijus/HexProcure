import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db, pool } from "@/lib/db";
import { users } from "@/lib/db/schema";
import { hashPassword } from "@/lib/auth";
import { getAuthSecret } from "@/lib/auth-secret";
import { resetRateLimits } from "@/lib/api/request-guards";
import { createOAuthState } from "@/lib/integrations/oauth-state";
import { truncateAll } from "@/lib/testing/seed";
import { POST as login } from "./auth/login/route";
import { POST as logout } from "./auth/logout/route";
import { POST as locale } from "./locale/route";
import { GET as qboConnect } from "./integrations/qbo/connect/route";
import { GET as qboCallback } from "./integrations/qbo/callback/route";

vi.mock("@/lib/api/helpers", async (orig) => ({
  ...(await orig<typeof import("@/lib/api/helpers")>()),
  getActor: vi.fn(async () => ({ id: "u1", role: "ADMIN" })),
}));

type Send = (origin: string, headers: Record<string, string>) => Promise<Response>;

const json = (url: string, headers: Record<string, string>, body: unknown) =>
  new Request(url, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });

const COOKIES: [name: string, send: Send, expected: RegExp][] = [
  [
    "session at login",
    (o, h) => login(json(`${o}/api/v1/auth/login`, h, { email: "c@hex.test", password: "password123" })),
    /^hexprocure_session=[^;]+; HttpOnly; Path=\/; SameSite=Lax; Max-Age=604800/,
  ],
  [
    "session at logout",
    (o, h) => logout(new Request(`${o}/api/v1/auth/logout`, { method: "POST", headers: h })),
    /^hexprocure_session=; HttpOnly; Path=\/; SameSite=Lax; Max-Age=0/,
  ],
  [
    "language",
    (o, h) => locale(json(`${o}/api/v1/locale`, h, { locale: "pirate" })),
    /^hexprocure_locale=pirate; HttpOnly; Path=\/; SameSite=Lax; Max-Age=31536000/,
  ],
  [
    "OAuth state",
    (o, h) => qboConnect(new Request(`${o}/api/v1/integrations/qbo/connect`, { headers: h })),
    /^hexprocure_oauth_state=[^;]+; HttpOnly; Path=\/; SameSite=Lax; Max-Age=600/,
  ],
  [
    "OAuth state cleared",
    (o, h) => {
      const { state, cookie } = createOAuthState(getAuthSecret());
      const url = `${o}/api/v1/integrations/qbo/callback?code=c&realmId=1&state=${state}`;
      return qboCallback(new Request(url, { headers: { ...h, cookie: cookie.split(";")[0] } }));
    },
    /^hexprocure_oauth_state=; HttpOnly; Path=\/; SameSite=Lax; Max-Age=0/,
  ],
];

beforeEach(async () => {
  resetRateLimits();
  await truncateAll();
  await db.insert(users).values({ name: "C", email: "c@hex.test", passwordHash: hashPassword("password123") });
  vi.stubEnv("QBO_CLIENT_ID", "cid");
  vi.stubEnv("QBO_CLIENT_SECRET", "csec");
  vi.stubEnv("INTEGRATION_REDIRECT_URI", "https://procure.example.com/callback");
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ access_token: "a", refresh_token: "r", expires_in: 3600 })));
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

afterAll(async () => {
  await pool.end();
});

describe.each(COOKIES)("the %s cookie", (_name, send, expected) => {
  const setCookie = async (origin: string, proto?: string) => {
    const res = await send(origin, proto === undefined ? {} : { "x-forwarded-proto": proto });
    const header = res.headers.get("set-cookie") ?? "";
    expect(header).toMatch(expected);
    return header.replace(expected, "");
  };

  it.each(["https", "HTTPS", "https, http"])("is Secure behind a proxy that says %j", async (proto) => {
    expect(await setCookie("http://x", proto)).toBe("; Secure");
  });

  it.each(["http", "", "http, https", undefined])("is not Secure on plain HTTP with header %j", async (proto) => {
    expect(await setCookie("http://x", proto)).toBe("");
  });

  it("is Secure when the request URL is https", async () => {
    expect(await setCookie("https://x")).toBe("; Secure");
  });

  // Next builds request.url from the same header, so an https URL does not outvote a chain that starts with http.
  it("is not Secure when the header starts with http, even with an https request URL", async () => {
    expect(await setCookie("https://x", "http, https")).toBe("");
  });

  it("is Secure when the header is empty and the request URL is https", async () => {
    expect(await setCookie("https://x", "")).toBe("; Secure");
  });
});
