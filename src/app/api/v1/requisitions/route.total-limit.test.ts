import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { db, pool } from "@/lib/db";
import { requisitions } from "@/lib/db/schema";
import { seedOrg, truncateAll } from "@/lib/testing/seed";
import { apiRequest, sessionCookie } from "@/lib/testing/api";
import { POST } from "./route";

beforeEach(truncateAll);
afterAll(() => pool.end());

describe("POST /api/v1/requisitions total limit", () => {
  it("rejects a total above the integer range with 400 and stores nothing", async () => {
    const org = await seedOrg();
    const cookie = await sessionCookie("REQUESTER");
    const line = { description: "x", quantity: 100_000, unitPriceMinor: 30_000 };
    const res = await POST(apiRequest(cookie, "POST", { supplierId: org.supplier.id, costCenterId: org.cc.id, lines: [line] }));
    expect(res.status).toBe(400);
    expect((await res.json()).error.message).toMatch(/total/i);
    expect(await db.select().from(requisitions)).toHaveLength(0);
  });
});
