import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { pool } from "@/lib/db";
import { seedOrg, truncateAll } from "@/lib/testing/seed";
import { apiRequest, sessionCookie } from "@/lib/testing/api";
import { POST } from "./route";

beforeEach(truncateAll);
afterAll(() => pool.end());

async function setup() {
  const s = await seedOrg();
  const cookie = await sessionCookie("FINANCE");
  const body = (count: number) => ({
    supplierId: s.supplier.id,
    number: "CAP-1",
    currency: "EUR",
    issueDate: `${s.yearMonth}-15`,
    lines: Array.from({ length: count }, (_, i) => ({ description: `l${i}`, quantity: 1, unitPriceMinor: 1, costCenterId: s.cc.id })),
  });
  return { cookie, body };
}

describe("POST /invoices body limits", () => {
  it("accepts 500 lines and refuses 501 with a sentence that names the cap", async () => {
    const { cookie, body } = await setup();
    const over = await POST(apiRequest(cookie, "POST", body(501)));
    expect(over.status).toBe(400);
    expect((await over.json()).error).toMatchObject({ code: "VALIDATION", message: "an invoice takes at most 500 lines" });
    expect((await POST(apiRequest(cookie, "POST", body(500)))).status).toBe(201);
  });

  it("says that a numeric number must be a string", async () => {
    const { cookie, body } = await setup();
    const res = await POST(apiRequest(cookie, "POST", { ...body(1), number: 5 }));
    expect(res.status).toBe(400);
    expect((await res.json()).error.message).toBe("number must be a string");
  });
});
