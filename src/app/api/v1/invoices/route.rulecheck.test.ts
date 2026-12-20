import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { db, pool } from "@/lib/db";
import { users } from "@/lib/db/schema";
import { truncateAll } from "@/lib/testing/seed";
import { seedReadFixture } from "@/lib/testing/read-fixture";
import { legacyToken } from "@/lib/testing/tokens";
import { createApiToken } from "@/lib/services/api-tokens";
import { startSession } from "@/lib/services/sessions";
import { runWithToken } from "@/lib/services/actor-context";
import { applyRuleTemplate } from "@/lib/services/invoice-rule-sets";
import { POST as create } from "./route";

beforeEach(truncateAll);
afterAll(() => pool.end());

describe("ruleCheck on the create answer", () => {
  it("create answers with ruleCheck", async () => {
    const f = await seedReadFixture();
    const headers = { authorization: `Bearer ${(await legacyToken(f.finance.id)).plaintext}`, "content-type": "application/json" };
    const body = { supplierId: f.supplier.id, purchaseOrderId: f.po.id, number: "INV-R", lines: [{ poLineId: f.line.id, quantity: 3, unitPriceMinor: 1000, taxRateBps: 1900 }] };
    const [a] = await db.insert(users).values({ name: "Ada", email: `ada-${crypto.randomUUID()}@hex.test`, role: "ADMIN" }).returning();
    await runWithToken(null, () => applyRuleTemplate("uk", { replace: false }, a.id));
    const res = await create(new Request("http://x/i", { method: "POST", headers, body: JSON.stringify({ ...body, number: "INV-S" }) }));
    expect(res.status).toBe(201);
    const made = await res.json();
    expect(made.ruleCheck.results.map((r: { key: string }) => r.key)).toContain("uk.due_date");
  });

  it("a write-only token gets ruleCheck null, a session gets the results", async () => {
    const f = await seedReadFixture();
    const [a] = await db.insert(users).values({ name: "Ada", email: `ada-${crypto.randomUUID()}@hex.test`, role: "ADMIN" }).returning();
    await runWithToken(null, () => applyRuleTemplate("uk", { replace: false }, a.id));
    const body = { supplierId: f.supplier.id, purchaseOrderId: f.po.id, lines: [{ poLineId: f.line.id, quantity: 3, unitPriceMinor: 1000, taxRateBps: 1900 }] };
    const post = (number: string, headers: Record<string, string>) =>
      create(new Request("http://x/api/v1/invoices", { method: "POST", headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify({ ...body, number }) }));
    const { plaintext } = await createApiToken({ name: "w", userId: f.finance.id, scopes: ["invoices:write"] });
    const viaToken = await post("INV-T", { authorization: `Bearer ${plaintext}` });
    expect(viaToken.status).toBe(201);
    expect((await viaToken.json()).ruleCheck).toBeNull();
    const viaSession = await post("INV-U", { cookie: `hexprocure_session=${await startSession(f.finance.id)}` });
    expect(viaSession.status).toBe(201);
    expect((await viaSession.json()).ruleCheck.results.map((r: { key: string }) => r.key)).toContain("uk.due_date");
  });
});
