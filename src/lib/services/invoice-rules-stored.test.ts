import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db, pool } from "@/lib/db";
import { invoiceRuleSets, invoices, users } from "@/lib/db/schema";
import { INVOICE_RULE_TEMPLATES } from "@/domain/invoice-rules/templates";
import { applyTemplate } from "@/domain/invoice-rules/rule-set";
import { truncateAll } from "@/lib/testing/seed";
import { apiRequest, idParams, sessionCookie } from "@/lib/testing/api";
import { seedReadFixture } from "@/lib/testing/read-fixture";
import { POST as approve } from "@/app/api/v1/invoices/[id]/approve/route";
import { getInvoice } from "./reads";
import { ruleFieldsByKey } from "./einvoice-check-read";
import { parseStoredRules } from "./invoice-rules-check";
import { applyRuleTemplate, getActiveRuleSet, turnOffRuleSet } from "./invoice-rule-sets";
import { runWithToken } from "./actor-context";

beforeEach(truncateAll);
afterAll(() => pool.end());

const SENTENCE = "The stored invoice rules cannot be read. An administrator must turn the rule set off or apply a template again.";

async function brokenSet() {
  const f = await seedReadFixture();
  const [admin] = await db.insert(users).values({ name: "Ada", email: `ada-${crypto.randomUUID()}@hex.test`, role: "ADMIN" }).returning();
  const set = await runWithToken(null, () => applyRuleTemplate("uk", {}, admin.id));
  await db.update(invoiceRuleSets).set({ rules: [{ key: "x" }] }).where(eq(invoiceRuleSets.id, set.id));
  return { f, admin, set };
}

describe("stored rules", () => {
  it("every template and its stored copy passes the check", () => {
    for (const t of Object.values(INVOICE_RULE_TEMPLATES)) {
      expect(parseStoredRules(JSON.parse(JSON.stringify(applyTemplate(t))))).not.toBeNull();
    }
    for (const bad of [null, {}, "x", [null], [{ key: "x" }]]) expect(parseStoredRules(bad)).toBeNull();
    const [rule] = applyTemplate(INVOICE_RULE_TEMPLATES.uk);
    expect(parseStoredRules([{ ...rule, params: { thresholdMinor: 1, thresholdCurrency: 5 } }])).toBeNull();
    expect(parseStoredRules([{ ...rule, check: { kind: "nope", fields: rule.check.fields } }])).toBeNull();
  });

  it("a malformed row makes the approval refuse with 409 and a sentence", async () => {
    const { f } = await brokenSet();
    await db.update(invoices).set({ status: "MATCHED" }).where(eq(invoices.id, f.invoice.id));
    const res = await approve(apiRequest(await sessionCookie("ADMIN"), "POST", {}), idParams(f.invoice.id));
    expect(res.status).toBe(409);
    expect((await res.json()).error.message).toBe(SENTENCE);
  });

  it("a malformed row leaves the invoice readable, gives the rule page a sentence and can be turned off", async () => {
    const { f, admin, set } = await brokenSet();
    expect((await getInvoice(f.invoice.id)).ruleCheck).toBeNull();
    expect(await ruleFieldsByKey(set.id)).toEqual({});
    await expect(runWithToken(null, () => getActiveRuleSet(admin.id))).rejects.toMatchObject({ code: "INVALID_STATE", message: SENTENCE });
    await expect(runWithToken(null, () => turnOffRuleSet(admin.id))).resolves.toMatchObject({ id: set.id });
  });
});
