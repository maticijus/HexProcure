import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { db, pool } from "@/lib/db";
import { users } from "@/lib/db/schema";
import { truncateAll } from "@/lib/testing/seed";
import { seedReadFixture } from "@/lib/testing/read-fixture";
import { createApiToken } from "@/lib/services/api-tokens";
import { applyRuleTemplate } from "@/lib/services/invoice-rule-sets";
import { startSession } from "@/lib/services/sessions";
import { createInvoice } from "@/lib/services/p2p";
import { POST as match } from "./route";

beforeEach(truncateAll);
afterAll(() => pool.end());

async function setup() {
  const f = await seedReadFixture();
  const [a] = await db.insert(users).values({ name: "Ada", email: `ada-${crypto.randomUUID()}@hex.test`, role: "ADMIN" }).returning();
  const invoice = await createInvoice(
    { supplierId: f.supplier.id, purchaseOrderId: f.po.id, number: "INV-M", lines: [{ poLineId: f.line.id, quantity: 2, unitPriceMinor: 1000, taxRateBps: 1900 }] },
    f.finance.id,
  );
  return { f, a, invoice };
}

const call = (id: string, headers: Record<string, string>) =>
  match(new Request(`http://x/api/v1/invoices/${id}/match`, { method: "POST", headers }), { params: Promise.resolve({ id }) });
const keys = (b: { ruleCheck: { results: { key: string }[] } | null }) => b.ruleCheck?.results.map((r) => r.key) ?? [];

describe("ruleCheck on the match answer", () => {
  it("a session gets the rule check", async () => {
    const { f, a, invoice } = await setup();
    await applyRuleTemplate("uk", { replace: false }, a.id);
    const cookie = `hexprocure_session=${await startSession(f.finance.id)}`;
    const res = await call(invoice.id, { cookie });
    expect(res.status).toBe(200);
    expect(keys(await res.json())).toContain("uk.due_date");
  });

  it("a token with invoices:write only gets no rule data", async () => {
    const { a, invoice } = await setup();
    await applyRuleTemplate("uk", { replace: false }, a.id);
    const { plaintext } = await createApiToken({ name: "w", userId: a.id, scopes: ["invoices:write"] });
    const res = await call(invoice.id, { authorization: `Bearer ${plaintext}` });
    expect(res.status).toBe(200);
    expect((await res.json()).ruleCheck).toBeNull();
  });

  it("a token that may read the invoice gets the rule check", async () => {
    const { a, invoice } = await setup();
    await applyRuleTemplate("uk", { replace: false }, a.id);
    const { plaintext } = await createApiToken({ name: "rw", userId: a.id, scopes: ["invoices:write", "invoices:read"] });
    const res = await call(invoice.id, { authorization: `Bearer ${plaintext}` });
    expect(keys(await res.json())).toContain("uk.due_date");
  });

  it("with no active set the match answer has ruleCheck null", async () => {
    const { f, invoice } = await setup();
    const cookie = `hexprocure_session=${await startSession(f.finance.id)}`;
    const res = await call(invoice.id, { cookie });
    expect(res.status).toBe(200);
    expect((await res.json()).ruleCheck).toBeNull();
  });
});
