import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { pool } from "@/lib/db";
import { bearerRequest, idParams } from "@/lib/testing/api";
import { createApiToken } from "@/lib/services/api-tokens";
import { seedOrg, truncateAll } from "@/lib/testing/seed";
import { POST as create } from "./route";
import { PATCH as patch } from "./[id]/route";

beforeEach(truncateAll);
afterAll(() => pool.end());

const url = "http://x/api/v1/contracts";

async function setup() {
  const org = await seedOrg();
  const { plaintext } = await createApiToken({ name: "bot", userId: org.finance.id, kind: "agent", agentLabel: "Bot", scopes: ["contracts:read", "contracts:write"] });
  const body = (extra: Record<string, unknown> = {}) => ({
    supplierId: org.supplier.id, title: "Cleaning", type: "SERVICE", startDate: "2027-01-01", endDate: "2027-12-31", ...extra,
  });
  return { org, plaintext, body };
}

describe("a token and the contract owner", () => {
  it("creates a contract owned by the token's owner when no owner is given", async () => {
    const s = await setup();
    const res = await create(bearerRequest(s.plaintext, "POST", s.body(), url));
    expect(res.status).toBe(201);
    expect((await res.json()).ownerUserId).toBe(s.org.finance.id);
  });

  it("refuses an owner other than its own on create", async () => {
    const s = await setup();
    const res = await create(bearerRequest(s.plaintext, "POST", s.body({ ownerUserId: s.org.requester.id }), url));
    expect(res.status).toBe(400);
    expect((await res.json()).error.message).toMatch(/owner/i);
  });

  it("refuses to change the owner on PATCH, even to itself", async () => {
    const s = await setup();
    const { id } = await (await create(bearerRequest(s.plaintext, "POST", s.body(), url))).json();
    for (const owner of [s.org.requester.id, s.org.finance.id]) {
      const res = await patch(bearerRequest(s.plaintext, "PATCH", { ownerUserId: owner }, `${url}/${id}`), idParams(id));
      expect(res.status).toBe(403);
    }
    expect((await patch(bearerRequest(s.plaintext, "PATCH", { notes: "ok" }, `${url}/${id}`), idParams(id))).status).toBe(200);
  });
});
