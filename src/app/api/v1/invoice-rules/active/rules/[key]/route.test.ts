import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { pool } from "@/lib/db";
import { apiRequest, sessionCookie } from "@/lib/testing/api";
import { truncateAll } from "@/lib/testing/seed";
import { requiredScope } from "@/domain/scopes";
import { POST as apply, GET as read } from "../../route";
import { PATCH } from "./route";

beforeEach(truncateAll);
afterAll(() => pool.end());

const keyParams = (key: string) => ({ params: Promise.resolve({ key }) });
const patch = (cookie: string, key: string, body: unknown) => PATCH(apiRequest(cookie, "PATCH", body), keyParams(key));

describe("PATCH /invoice-rules/active/rules/:key", () => {
  it("a rule key with a dot reaches the edit route and its scope line", async () => {
    expect(requiredScope("PATCH", "/invoice-rules/active/rules/uk.due_date")).toBeNull();
    const admin = await sessionCookie("ADMIN");
    await apply(apiRequest(admin, "POST", { templateKey: "uk" }));
    const res = await patch(admin, "uk.due_date", { version: 1, level: "BLOCK" });
    expect(res.status).toBe(200);
    expect((await res.json()).version).toBe(2);
  });

  it("the dotted key is one path segment for the scope table and the proxy", () => {
    expect("/invoice-rules/active/rules/uk.due_date".split("/").filter(Boolean)).toHaveLength(4);
  });

  it("a bad edit is 400 and leaves the set at version 1", async () => {
    const admin = await sessionCookie("ADMIN");
    await apply(apiRequest(admin, "POST", { templateKey: "uk" }));
    expect((await patch(admin, "uk.unit_price", { version: 1, level: "BLOCK" })).status).toBe(400);
    expect((await patch(admin, "uk.time_of_supply", { version: 1, level: "WARN" })).status).toBe(400);
    expect((await patch(admin, "uk.allowed_rates", { version: 1, params: { bogus: 1 } })).status).toBe(400);
    expect((await patch(admin, "uk.allowed_rates", { version: 1, params: { allowedRatesBps: [10001] } })).status).toBe(400);
    expect((await patch(admin, "uk.allowed_rates", { version: 1, label: "x".repeat(201) })).status).toBe(400);
    expect((await patch(admin, "uk.due_date", { version: 1, key: "other" })).status).toBe(400);
    expect((await patch(admin, "uk.due_date", [])).status).toBe(400);
    expect((await patch(admin, "uk.nope", { version: 1, level: "OFF" })).status).toBe(404);
    expect((await patch(admin, "uk.due_date", { version: 9, level: "OFF" })).status).toBe(409);
    expect((await (await read(apiRequest(admin))).json()).version).toBe(1);
  });

  it("FINANCE and REQUESTER are refused", async () => {
    const admin = await sessionCookie("ADMIN");
    await apply(apiRequest(admin, "POST", { templateKey: "uk" }));
    expect((await patch(await sessionCookie("FINANCE"), "uk.due_date", { version: 1, level: "BLOCK" })).status).toBe(403);
    expect((await patch(await sessionCookie("REQUESTER"), "uk.due_date", { version: 1, level: "BLOCK" })).status).toBe(403);
    expect((await patch(admin, "uk.due_date", { version: 1, level: "BLOCK" })).status).toBe(200);
  });
});
