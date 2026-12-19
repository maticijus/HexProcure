import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { pool } from "@/lib/db";
import { apiRequest, sessionCookie } from "@/lib/testing/api";
import { truncateAll } from "@/lib/testing/seed";
import { POST as apply } from "../../../route";
import { PATCH } from "../route";
import { POST } from "./route";

beforeEach(truncateAll);
afterAll(() => pool.end());

const keyParams = (key: string) => ({ params: Promise.resolve({ key }) });

describe("POST /invoice-rules/active/rules/:key/reset", () => {
  it("ADMIN resets a changed rule; FINANCE cannot; a stale version is 409", async () => {
    const admin = await sessionCookie("ADMIN");
    await apply(apiRequest(admin, "POST", { templateKey: "uk" }));
    await PATCH(apiRequest(admin, "PATCH", { version: 1, level: "BLOCK" }), keyParams("uk.due_date"));
    const finance = await sessionCookie("FINANCE");
    expect((await POST(apiRequest(finance, "POST", { version: 2 }), keyParams("uk.due_date"))).status).toBe(403);
    expect((await POST(apiRequest(admin, "POST", { version: 1 }), keyParams("uk.due_date"))).status).toBe(409);
    const res = await POST(apiRequest(admin, "POST", { version: 2 }), keyParams("uk.due_date"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.rules.find((r: { key: string }) => r.key === "uk.due_date").level).toBe("WARN");
    expect((await POST(apiRequest(admin, "POST", { version: 3 }), keyParams("uk.nope"))).status).toBe(404);
  });
});
