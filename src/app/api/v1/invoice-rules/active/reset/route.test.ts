import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { pool } from "@/lib/db";
import { apiRequest, sessionCookie } from "@/lib/testing/api";
import { truncateAll } from "@/lib/testing/seed";
import { POST as apply } from "../route";
import { POST } from "./route";

beforeEach(truncateAll);
afterAll(() => pool.end());

describe("POST /invoice-rules/active/reset", () => {
  it("reset all needs ADMIN and a current version", async () => {
    const admin = await sessionCookie("ADMIN");
    const finance = await sessionCookie("FINANCE");
    await apply(apiRequest(admin, "POST", { templateKey: "uk" }));
    expect((await POST(apiRequest(finance, "POST", { version: 1 }))).status).toBe(403);
    expect((await POST(apiRequest(admin, "POST", { version: 7 }))).status).toBe(409);
    expect((await POST(apiRequest(admin, "POST", { version: 1 }))).status).toBe(200);
  });
});
