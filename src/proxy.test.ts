import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { NextRequest } from "next/server";
import { proxy } from "./proxy";
import { resetRateLimits } from "@/lib/api/request-guards";
import { DEMO_DENY, DEMO_FILE_BODY_BYTES, DEMO_MAX_BODY_BYTES, DEMO_PDF_PER_MIN } from "@/lib/demo/mode";

const call = (method: string, path: string, ip = "1.1.1.1", headers: Record<string, string> = {}) =>
  proxy(
    new NextRequest(`https://procure.example.com${path}`, {
      method,
      headers: {
        host: "procure.example.com",
        origin: "https://procure.example.com",
        "x-real-ip": ip,
        cookie: "hexprocure_session=abc",
        ...headers,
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

  it("limits a CSV import and a purchase order PDF too, only with the switch", async () => {
    const pdf = "/api/v1/purchase-orders/6b0e8c3e-1d5a-4a57-9a8a-3f5f1d2b7c11/pdf";
    for (const [method, path, limit] of [
      ["POST", "/api/v1/suppliers/import", 2],
      ["POST", "/api/v1/cost-centers/import", 2],
      ["POST", "/api/v1/categories/import", 2],
      ["GET", pdf, DEMO_PDF_PER_MIN],
      ["HEAD", pdf, DEMO_PDF_PER_MIN],
    ] as const) {
      resetRateLimits();
      vi.stubEnv("HEXPROCURE_DEMO", "1");
      expect((await burst(method, path, limit)).status, `${method} ${path}`).toBe(200);
      expect((await call(method, path)).status, `${method} ${path} over the limit`).toBe(429);
      vi.stubEnv("HEXPROCURE_DEMO", "");
      resetRateLimits();
      expect((await burst(method, path, limit + 1)).status, `${method} ${path} without`).toBe(200);
    }
  });

  it("refuses a mutating request over the body cap or with a body of unknown size, only with the switch", async () => {
    const over = { "content-length": String(DEMO_MAX_BODY_BYTES + 1) };
    const chunked = { "transfer-encoding": "chunked" };
    const cases = [
      ["POST", "/api/v1/requisitions", over, 413],
      ["PATCH", "/api/v1/requisitions/x", over, 413],
      ["PUT", "/api/v1/suppliers/x/bank-details", over, 413],
      ["DELETE", "/api/v1/contracts/x", over, 413],
      ["POST", "/api/v1/auth/login", over, 413], // a public path, answered before the session check
      ["POST", "/api/v1/requisitions", chunked, 411],
      ["POST", "/api/v1/requisitions", { "content-length": "1e9" }, 411],
      ["POST", "/api/v1/requisitions", { "content-length": String(DEMO_MAX_BODY_BYTES) }, 200],
      ["POST", "/api/v1/requisitions", { "content-length": "0" }, 200],
      ["POST", "/api/v1/requisitions/x/submit", {}, 200], // no body at all
    ] as const;
    for (const [i, [method, path, headers, status]] of cases.entries()) {
      const label = `${method} ${path} ${JSON.stringify(headers)}`;
      vi.stubEnv("HEXPROCURE_DEMO", "1");
      const res = await call(method, path, `10.1.0.${i}`, headers);
      expect(res.status, label).toBe(status);
      if (status !== 200) expect((await res.json()).error.code, label).toBe("VALIDATION");
      vi.stubEnv("HEXPROCURE_DEMO", "");
      expect((await call(method, path, `10.1.0.${i}`, headers)).status, `${label} without`).toBe(200);
    }
  });

  it("caps a normal body at 32 KiB and a recurring order template at 8 KiB, only with the switch", async () => {
    const cases = [
      ["POST", "/api/v1/requisitions", 32 * 1024],
      ["POST", "/api/v1/order-templates", 8 * 1024],
      ["POST", "/API/v1/order%2Dtemplates/", 8 * 1024],
      ["PATCH", "/api/v1/order-templates/x", 8 * 1024], // no such route today; one that edits a template is covered when it comes
    ] as const;
    for (const [i, [method, path, cap]] of cases.entries()) {
      const send = async (length: number) => (await call(method, path, `10.3.0.${i}`, { "content-length": String(length) })).status;
      vi.stubEnv("HEXPROCURE_DEMO", "1");
      expect(await send(cap), `${method} ${path}`).toBe(200);
      expect(await send(cap + 1), `${method} ${path} over the cap`).toBe(413);
      vi.stubEnv("HEXPROCURE_DEMO", "");
      expect(await send(cap + 1), `${method} ${path} without`).toBe(200);
    }
  });

  it("refuses to run the recurring templates, and still takes a new template", async () => {
    vi.stubEnv("HEXPROCURE_DEMO", "1");
    expect((await call("POST", "/api/v1/order-templates/run")).status).toBe(403);
    expect((await call("POST", "/api/v1/order-templates")).status).toBe(200);
  });

  it("gives the four file imports their own cap, by exact route and method", async () => {
    vi.stubEnv("HEXPROCURE_DEMO", "1");
    const routes = Object.entries(DEMO_FILE_BODY_BYTES);
    expect(routes.map(([path]) => path).sort()).toEqual([
      "/api/v1/categories/import", "/api/v1/cost-centers/import", "/api/v1/invoices/import", "/api/v1/suppliers/import",
    ]);
    for (const [i, [path, cap]] of routes.entries()) {
      const send = async (method: string, p: string, length: number) => (await call(method, p, `10.2.0.${i}`, { "content-length": String(length) })).status;
      expect(await send("POST", path, cap), path).toBe(200);
      expect(await send("POST", path, cap + 1), path).toBe(413);
      expect(await send("PATCH", path, cap), path).toBe(413);
      expect(await send("POST", `${path}/x`, cap), path).toBe(413);
    }
  });
});
