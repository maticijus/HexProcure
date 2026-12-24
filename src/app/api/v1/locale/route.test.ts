import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { resetRateLimits } from "@/lib/api/request-guards";
import { proxy } from "@/proxy";
import { POST } from "./route";

const HOST = "procure.example.com";
const post = (path: string, body: string, origin = `https://${HOST}`) =>
  new NextRequest(`https://${HOST}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", host: HOST, origin },
    body,
  });
const choose = (locale: unknown) => POST(post("/api/v1/locale", JSON.stringify({ locale })));

beforeEach(resetRateLimits);
afterEach(() => resetRateLimits());

describe("POST /api/v1/locale", () => {
  it("sets the cookie for a registered locale: HttpOnly, Lax, whole site, one year", async () => {
    const res = await choose("pirate");
    expect(res.status).toBe(200);
    expect(res.headers.get("set-cookie")).toBe("hexprocure_locale=pirate; HttpOnly; Path=/; SameSite=Lax; Max-Age=31536000; Secure");
  });

  it("sets no Secure for an http request without a forwarded header", async () => {
    const res = await POST(
      new NextRequest(`http://${HOST}/api/v1/locale`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: '{"locale":"pirate"}',
      }),
    );
    expect(res.headers.get("set-cookie")).toBe("hexprocure_locale=pirate; HttpOnly; Path=/; SameSite=Lax; Max-Age=31536000");
  });

  it("refuses anything that is not a registered locale, without echoing it", async () => {
    for (const value of ["xx-unknown-value", "__proto__", "constructor", "pirate; Domain=evil", "../pirate", 7, null, ["pirate"]]) {
      const res = await choose(value);
      expect(res.status, String(value)).toBe(400);
      expect(res.headers.get("set-cookie")).toBeNull();
      expect(await res.text()).not.toContain("xx-unknown");
    }
  });

  it("refuses a body that is not a JSON object", async () => {
    for (const body of ["nope", "null", "[]", ""]) {
      expect((await POST(post("/api/v1/locale", body))).status, body).toBe(400);
    }
  });

  it("refuses a body over the small body cap", async () => {
    const res = await choose("x".repeat(20_000));
    expect(res.status).toBe(400);
  });
});

describe("the proxy in front of the route", () => {
  const through = (request: NextRequest) => proxy(request);

  it("lets a signed-out visitor choose a language", async () => {
    const res = await through(post("/api/v1/locale", '{"locale":"pirate"}'));
    expect(res.headers.get("x-middleware-next")).toBe("1");
  });

  it("still refuses a foreign Origin", async () => {
    const res = await through(post("/api/v1/locale", '{"locale":"pirate"}', "https://evil.example.com"));
    expect(res.status).toBe(403);
  });

  it("still refuses another signed-out POST under /api/v1", async () => {
    const res = await through(post("/api/v1/requisitions", "{}"));
    expect(res.status).toBe(403);
  });

  it("applies the mutation limit, not the sign-in limit", async () => {
    for (let i = 0; i < 60; i++) expect((await through(post("/api/v1/locale", "{}"))).status).toBe(200);
    expect((await through(post("/api/v1/locale", "{}"))).status).toBe(429);
  });
});
