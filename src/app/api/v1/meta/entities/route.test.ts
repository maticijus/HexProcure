import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { pool } from "@/lib/db";
import { bearerRequest } from "@/lib/testing/api";
import { createApiToken } from "@/lib/services/api-tokens";
import { seedOrg, truncateAll } from "@/lib/testing/seed";
import { GET } from "./route";

let org: Awaited<ReturnType<typeof seedOrg>>;
beforeEach(async () => {
  await truncateAll();
  org = await seedOrg();
});
afterAll(async () => {
  await pool.end();
});

const url = (type: string) => `http://x/api/v1/meta/entities?type=${type}`;
const token = (scopes: string[]) => createApiToken({ name: "t", userId: org.finance.id, kind: "agent", agentLabel: "Bot", scopes }).then((r) => r.plaintext);

describe("/api/v1/meta/entities needs the read scope of the type it lists", () => {
  it.each([
    ["requisition", "requisitions:read"],
    ["purchase_order", "purchase-orders:read"],
    ["invoice", "invoices:read"],
    ["contract", "contracts:read"],
  ])("%s needs %s on top of the route scope", async (type, scope) => {
    const without = await token(scope === "requisitions:read" ? ["analytics:read"] : ["requisitions:read"]);
    const denied = await GET(bearerRequest(without, "GET", undefined, url(type)));
    expect(denied.status).toBe(403);
    expect((await denied.json()).error.message).toContain(scope === "requisitions:read" ? "requisitions:read" : scope);
    const allowed = await token(["requisitions:read", scope]);
    expect((await GET(bearerRequest(allowed, "GET", undefined, url(type)))).status).toBe(200);
  });
});
