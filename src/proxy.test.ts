import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { NextRequest } from "next/server";
import { proxy } from "./proxy";
import { resetRateLimits } from "@/lib/api/request-guards";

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
