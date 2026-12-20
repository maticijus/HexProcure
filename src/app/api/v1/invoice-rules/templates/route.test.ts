import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { pool } from "@/lib/db";
import { apiRequest, sessionCookie } from "@/lib/testing/api";
import { truncateAll } from "@/lib/testing/seed";
import { GET } from "./route";

beforeEach(truncateAll);
afterAll(() => pool.end());

describe("GET /invoice-rules/templates", () => {
  it("FINANCE and ADMIN list the three templates, others are refused", async () => {
    for (const role of ["FINANCE", "ADMIN"] as const) {
      const res = await GET(apiRequest(await sessionCookie(role)));
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.map((t: { key: string }) => t.key)).toEqual(["eu", "uk", "us"]);
      expect(body[1].rules.length).toBeGreaterThan(10);
      expect(body[1].rules[0]).toHaveProperty("maxLevel");
    }
    expect((await GET(apiRequest(await sessionCookie("REQUESTER")))).status).toBe(403);
    expect((await GET(apiRequest(await sessionCookie("MANAGER")))).status).toBe(403);
    expect((await GET(apiRequest(null))).status).toBe(403);
  });
});
