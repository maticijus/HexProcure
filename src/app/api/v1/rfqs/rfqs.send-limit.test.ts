import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { sql } from "drizzle-orm";
import { db, pool } from "@/lib/db";
import { seedOrg, truncateAll } from "@/lib/testing/seed";
import { bearerRequest, idParams } from "@/lib/testing/api";
import { createApiToken } from "@/lib/services/api-tokens";
import { POST as create } from "./route";
import { POST as send } from "./[id]/send/route";

beforeEach(truncateAll);
afterAll(() => pool.end());

describe("a refused send under an Idempotency-Key", () => {
  it("is not stored: the same key works once the 24 hour window has room", async () => {
    const org = await seedOrg();
    const { plaintext } = await createApiToken({
      name: "agent", userId: org.manager.id, kind: "agent", agentLabel: "Bot", scopes: ["sourcing:write", "sourcing:send"],
      autoApprove: { limitMinor: 10_000, dailyLimitMinor: 20_000, currency: "EUR" },
    });
    const draft = async () =>
      (await (await create(bearerRequest(plaintext, "POST", { title: "T", costCenterId: org.cc.id, lines: [{ description: "x", quantity: 1 }], supplierIds: [org.supplier.id] }, "http://x/api/v1/rfqs"))).json()).id as string;
    const go = (id: string, key: string) => send(bearerRequest(plaintext, "POST", undefined, `http://x/api/v1/rfqs/${id}/send`, { "idempotency-key": key }), idParams(id));
    for (let i = 0; i < 10; i++) expect((await go(await draft(), `k${i}`)).status).toBe(200);
    const blocked = await draft();
    const refused = await go(blocked, "again");
    expect(refused.status).toBe(429);
    expect((await refused.json()).error.code).toBe("RATE_LIMITED");
    await db.execute(sql`UPDATE audit_events SET created_at = now() - interval '25 hours' WHERE action = 'SENT'`);
    const retry = await go(blocked, "again");
    expect(retry.status).toBe(200);
    expect(retry.headers.get("idempotent-replay")).toBeNull();
  }, 120_000);
});
