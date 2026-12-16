import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { pool } from "@/lib/db";
import { truncateAll } from "@/lib/testing/seed";
import { apiRequest, sessionCookie } from "@/lib/testing/api";
import { GET } from "./route";

beforeEach(async () => {
  await truncateAll();
});

afterAll(async () => {
  await pool.end();
});

const url = (q = "") => `http://x/api/v1/analytics/accruals${q}`;

describe("GET /api/v1/analytics/accruals", () => {
  it("returns totals and rows for FINANCE and ADMIN", async () => {
    for (const role of ["FINANCE", "ADMIN"] as const) {
      const res = await GET(apiRequest(await sessionCookie(role), "GET", undefined, url("?groupBy=costCenter")));
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ totals: [], rows: [] });
    }
  });

  it("forbids other roles", async () => {
    for (const role of ["REQUESTER", "MANAGER"] as const) {
      const res = await GET(apiRequest(await sessionCookie(role), "GET", undefined, url()));
      expect(res.status).toBe(403);
    }
  });

  it("rejects a bad groupBy or asOf with 400", async () => {
    const cookie = await sessionCookie("FINANCE");
    for (const q of ["?groupBy=month", "?asOf=2026-13-01", "?asOf=yesterday"]) {
      const res = await GET(apiRequest(cookie, "GET", undefined, url(q)));
      expect(res.status).toBe(400);
    }
  });
});
