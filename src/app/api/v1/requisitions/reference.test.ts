import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { pool } from "@/lib/db";
import { seedOrg, truncateAll } from "@/lib/testing/seed";
import { bearerRequest } from "@/lib/testing/api";
import { createApiToken } from "@/lib/services/api-tokens";
import { GET, POST } from "./route";

beforeEach(async () => {
  await truncateAll();
});
afterAll(async () => {
  await pool.end();
});

async function setup() {
  const s = await seedOrg();
  const { plaintext } = await createApiToken({ name: "b", userId: s.manager.id, kind: "agent", agentLabel: "Bot", scopes: ["requisitions:read", "requisitions:write"] });
  const body = (extra: Record<string, unknown> = {}) => ({ supplierId: s.supplier.id, costCenterId: s.cc.id, lines: [{ description: "x", quantity: 1, unitPriceMinor: 100 }], ...extra });
  return { s, token: plaintext, body };
}
const list = (token: string, query: string) => GET(bearerRequest(token, "GET", undefined, `http://x/api/v1/requisitions${query}`));

describe("requisition client reference", () => {
  it("is stored on create and finds the draft by exact reference", async () => {
    const { token, body } = await setup();
    await POST(bearerRequest(token, "POST", body({ clientReference: "order-42" }), "http://x/api/v1/requisitions"));
    await POST(bearerRequest(token, "POST", body({ clientReference: "order-43" }), "http://x/api/v1/requisitions"));
    await POST(bearerRequest(token, "POST", body(), "http://x/api/v1/requisitions"));
    const found = await (await list(token, "?reference=order-42")).json();
    expect(found.requisitions).toHaveLength(1);
    expect(found.requisitions[0]).toMatchObject({ clientReference: "order-42", status: "DRAFT" });
    expect((await (await list(token, "?reference=nope")).json()).requisitions).toEqual([]);
  });

  it("rejects an over-long or non-string reference and an over-long filter", async () => {
    const { token, body } = await setup();
    for (const clientReference of ["x".repeat(101), 5, "  "]) {
      const res = await POST(bearerRequest(token, "POST", body({ clientReference }), "http://x/api/v1/requisitions"));
      expect(res.status, String(clientReference)).toBe(400);
    }
    expect((await list(token, `?reference=${"x".repeat(101)}`)).status).toBe(400);
  });
});
