import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { db, pool } from "@/lib/db";
import { invoiceRuleSets, users } from "@/lib/db/schema";
import { apiRequest, bearerRequest, idParams, sessionCookie } from "@/lib/testing/api";
import { legacyToken } from "@/lib/testing/tokens";
import { truncateAll } from "@/lib/testing/seed";
import { createApiToken } from "@/lib/services/api-tokens";
import { DELETE, GET, POST } from "./route";
import { POST as resetAll } from "./reset/route";
import { PATCH as patchRule } from "./rules/[key]/route";
import { POST as resetOne } from "./rules/[key]/reset/route";
import { GET as templates } from "../templates/route";

beforeEach(truncateAll);
afterAll(() => pool.end());

const keyParams = (key: string) => ({ params: Promise.resolve({ key }) });

describe("/invoice-rules/active", () => {
  it("ADMIN applies (201), FINANCE reads (200), FINANCE cannot apply (403)", async () => {
    const admin = await sessionCookie("ADMIN");
    const finance = await sessionCookie("FINANCE");
    expect((await GET(apiRequest(finance))).status).toBe(404);
    expect((await POST(apiRequest(finance, "POST", { templateKey: "uk" }))).status).toBe(403);
    const res = await POST(apiRequest(admin, "POST", { templateKey: "uk" }));
    expect(res.status).toBe(201);
    expect((await res.json()).version).toBe(1);
    const read = await GET(apiRequest(finance));
    expect(read.status).toBe(200);
    expect((await read.json()).templateKey).toBe("uk");
    expect((await GET(apiRequest(await sessionCookie("REQUESTER")))).status).toBe(403);
  });

  it("a second apply is 409 and replace:true is 201", async () => {
    const admin = await sessionCookie("ADMIN");
    await POST(apiRequest(admin, "POST", { templateKey: "uk" }));
    expect((await POST(apiRequest(admin, "POST", { templateKey: "eu" }))).status).toBe(409);
    expect((await POST(apiRequest(admin, "POST", { templateKey: "eu", replace: true }))).status).toBe(201);
    expect((await POST(apiRequest(admin, "POST", { templateKey: "xx", replace: true }))).status).toBe(400);
    expect((await POST(apiRequest(admin, "POST", { templateKey: "eu", replace: "yes" }))).status).toBe(400);
  });

  it("a body over 16 KB is refused before it is parsed", async () => {
    const admin = await sessionCookie("ADMIN");
    const res = await POST(apiRequest(admin, "POST", `{"templateKey":"uk","pad":"${"x".repeat(17_000)}"}`));
    expect(res.status).toBe(400);
    expect((await res.json()).error.message).toMatch(/16384/);
    expect(await db.select().from(invoiceRuleSets)).toHaveLength(0);
  });

  it("not JSON, an array and null are 400", async () => {
    const admin = await sessionCookie("ADMIN");
    for (const body of ["{nope", "[]", "null", '"uk"']) expect((await POST(apiRequest(admin, "POST", body))).status).toBe(400);
  });

  it("DELETE turns the set off", async () => {
    const admin = await sessionCookie("ADMIN");
    const finance = await sessionCookie("FINANCE");
    expect((await DELETE(apiRequest(admin, "DELETE"))).status).toBe(404);
    await POST(apiRequest(admin, "POST", { templateKey: "uk" }));
    expect((await DELETE(apiRequest(finance, "DELETE"))).status).toBe(403);
    expect((await DELETE(apiRequest(admin, "DELETE"))).status).toBe(200);
    expect((await GET(apiRequest(admin))).status).toBe(404);
  });

  it("reset all needs ADMIN and a current version", async () => {
    const admin = await sessionCookie("ADMIN");
    const finance = await sessionCookie("FINANCE");
    await POST(apiRequest(admin, "POST", { templateKey: "uk" }));
    expect((await resetAll(apiRequest(finance, "POST", { version: 1 }))).status).toBe(403);
    expect((await resetAll(apiRequest(admin, "POST", { version: 7 }))).status).toBe(409);
    expect((await resetAll(apiRequest(admin, "POST", { version: 1 }))).status).toBe(200);
  });

  it("an API token is refused on every route, a legacy:full token included", async () => {
    const [u] = await db.insert(users).values({ name: "Ada", email: `a-${crypto.randomUUID()}@hex.test`, role: "ADMIN" }).returning();
    const legacy = await legacyToken(u.id);
    const scoped = await createApiToken({ name: "t", userId: u.id, scopes: ["invoices:read"] });
    const url = (p: string) => `http://x/api/v1/invoice-rules/${p}`;
    for (const plain of [legacy.plaintext, scoped.plaintext]) {
      const calls = [
        templates(bearerRequest(plain, "GET", undefined, url("templates"))),
        GET(bearerRequest(plain, "GET", undefined, url("active"))),
        POST(bearerRequest(plain, "POST", { templateKey: "uk" }, url("active"))),
        DELETE(bearerRequest(plain, "DELETE", undefined, url("active"))),
        resetAll(bearerRequest(plain, "POST", { version: 1 }, url("active/reset"))),
        patchRule(bearerRequest(plain, "PATCH", { version: 1, level: "WARN" }, url("active/rules/uk.due_date")), keyParams("uk.due_date")),
        resetOne(bearerRequest(plain, "POST", { version: 1 }, url("active/rules/uk.due_date/reset")), keyParams("uk.due_date")),
      ];
      for (const res of await Promise.all(calls)) expect(res.status).toBe(403);
    }
    expect(await db.select().from(invoiceRuleSets)).toHaveLength(0);
    void idParams;
  });
});
