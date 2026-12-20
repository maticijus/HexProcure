import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { pool } from "@/lib/db";
import { apiRequest, idParams, sessionCookie } from "@/lib/testing/api";
import { truncateAll } from "@/lib/testing/seed";
import { POST } from "./route";

beforeEach(truncateAll);
afterAll(() => pool.end());

describe("POST /invoices/:id/approve", () => {
  it("a malformed id answers 400, an unknown id 404 for FINANCE and 403 for a REQUESTER", async () => {
    expect((await POST(apiRequest(await sessionCookie("ADMIN"), "POST"), idParams("not-a-uuid"))).status).toBe(400);
    expect((await POST(apiRequest(await sessionCookie("FINANCE"), "POST"), idParams(crypto.randomUUID()))).status).toBe(404);
    expect((await POST(apiRequest(await sessionCookie("REQUESTER"), "POST"), idParams(crypto.randomUUID()))).status).toBe(403);
  });
});
