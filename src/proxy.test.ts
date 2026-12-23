import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { NextRequest } from "next/server";
import { proxy } from "./proxy";
import { resetRateLimits } from "@/lib/api/request-guards";
import { DEMO_DENY } from "@/lib/demo/mode";

const call = (method: string, path: string, ip = "1.1.1.1") =>
  proxy(
    new NextRequest(`https://procure.example.com${path}`, {
      method,
      headers: {
        host: "procure.example.com",
        origin: "https://procure.example.com",
        "x-real-ip": ip,
        cookie: "hexprocure_session=abc",
      },
    }),
  );

const burst = async (method: string, path: string, n: number, ip?: string) => {
  let last = await call(method, path, ip);
  for (let i = 1; i < n; i++) last = await call(method, path, ip);
  return last;
};

beforeEach(() => {
  vi.stubEnv("TRUST_PROXY", "true"); // x-real-ip is only honoured behind a trusted proxy
  resetRateLimits();
});
afterEach(() => vi.unstubAllEnvs());

describe("middleware API rate limits", () => {
  it("lets GET requests exceed the mutation limit up to the read limit", async () => {
    expect((await burst("GET", "/api/v1/requisitions", 61)).status).not.toBe(429);
    expect((await burst("HEAD", "/api/v1/suppliers", 61)).status).not.toBe(429);
  });

  it("returns 429 for GET past the read limit", async () => {
    vi.stubEnv("RATE_LIMIT_READ_PER_MIN", "100");
    expect((await burst("GET", "/api/v1/requisitions", 100)).status).not.toBe(429);
    expect((await call("GET", "/api/v1/requisitions")).status).toBe(429);
  });

  it("returns 429 for POST past the mutation limit", async () => {
    expect((await burst("POST", "/api/v1/requisitions", 60)).status).not.toBe(429);
    expect((await call("POST", "/api/v1/requisitions")).status).toBe(429);
  });

  it("keeps login on the auth limit even for GET", async () => {
    expect((await burst("POST", "/api/v1/auth/login", 10)).status).not.toBe(429);
    expect((await call("POST", "/api/v1/auth/login")).status).toBe(429);
    expect((await burst("GET", "/api/v1/auth/register", 10, "2.2.2.2")).status).not.toBe(429);
    expect((await call("GET", "/api/v1/auth/register", "2.2.2.2")).status).toBe(429);
  });
});

describe("public password reset and invitation routes", () => {
  const anon = (path: string, method = "POST") =>
    proxy(new NextRequest(`https://procure.example.com${path}`, { method, headers: { host: "procure.example.com", origin: "https://procure.example.com", "x-real-ip": "3.3.3.3" } }));

  it("the 11th auth request in a minute from one client gets 429", async () => {
    for (let i = 0; i < 10; i++) expect((await anon("/api/v1/auth/password-reset")).status).toBe(200);
    expect((await anon("/api/v1/auth/password-reset")).status).toBe(429);
    // every public auth route draws on the same per-client auth budget
    expect((await anon("/api/v1/auth/password-reset/confirm")).status).toBe(429);
  });

  it("lets a signed-out visitor reach the three pages and the two public API routes", async () => {
    for (const path of ["/forgot-password", "/reset-password", "/accept-invite"]) expect((await anon(path, "GET")).status, path).toBe(200);
    expect((await anon("/api/v1/auth/invitations/accept")).status).toBe(200);
    expect((await anon("/api/v1/auth/password-reset/confirm")).status).toBe(200);
  });

  it("keeps the invitation sender behind a session", async () => {
    expect((await anon("/api/v1/users/6b0e8c3e-1d5a-4a57-9a8a-3f5f1d2b7c11/invitation")).status).toBe(403);
  });
});

describe("bearer tokens", () => {
  const bare = (path: string, authorization?: string) =>
    proxy(
      new NextRequest(`https://procure.example.com${path}`, {
        method: "GET",
        headers: { host: "procure.example.com", ...(authorization ? { authorization } : {}) },
      }),
    );

  it("lets an API token request through without a cookie; the route verifies it", async () => {
    expect((await bare("/api/v1/requisitions", "Bearer hxp_abc")).status).toBe(200);
  });
  it("still refuses API calls with neither cookie nor Authorization header, and tokens on pages", async () => {
    expect((await bare("/api/v1/requisitions")).status).toBe(403);
    expect((await bare("/api/v1/requisitions", "Bearer other")).status).toBe(200); // getActor answers 401, never the cookie
    expect((await bare("/dashboard", "Bearer hxp_abc")).status).toBe(307);
  });
});

describe("demo mode", () => {
  const pairs = DEMO_DENY.map(([method, path]) => [method, path.replaceAll("*", "6b0e8c3e-1d5a-4a57-9a8a-3f5f1d2b7c11")] as const);

  it("answers 403 DEMO_MODE for every denied pair with the switch, and passes it without", async () => {
    expect(pairs.length).toBeGreaterThan(10);
    for (const [i, [method, path]] of pairs.entries()) {
      const ip = `10.0.0.${i}`;
      vi.stubEnv("HEXPROCURE_DEMO", "");
      expect((await call(method, path, ip)).status, `${method} ${path} without`).toBe(200);
      vi.stubEnv("HEXPROCURE_DEMO", "1");
      const res = await call(method, path, ip);
      expect(res.status, `${method} ${path} with`).toBe(403);
      expect(await res.json()).toEqual({ error: { code: "DEMO_MODE", message: "This action is turned off in the demo." } });
    }
  });

  it("still passes a route that is not on the list", async () => {
    vi.stubEnv("HEXPROCURE_DEMO", "1");
    expect((await call("POST", "/api/v1/requisitions")).status).toBe(200);
  });

  it("limits the e-invoice import to 10 a minute, only with the switch", async () => {
    vi.stubEnv("HEXPROCURE_DEMO", "1");
    expect((await burst("POST", "/api/v1/invoices/import", 10)).status).toBe(200);
    expect((await call("POST", "/api/v1/invoices/import")).status).toBe(429);
    vi.stubEnv("HEXPROCURE_DEMO", "");
    resetRateLimits();
    expect((await burst("POST", "/api/v1/invoices/import", 11)).status).toBe(200);
  });
});
