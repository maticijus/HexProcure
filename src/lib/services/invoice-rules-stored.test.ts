import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db, pool } from "@/lib/db";
import { invoiceRuleSets, invoices, users } from "@/lib/db/schema";
import { INVOICE_RULE_TEMPLATES } from "@/domain/invoice-rules/templates";
import { applyTemplate, maxLevel } from "@/domain/invoice-rules/rule-set";
import type { Rule, RuleLevel } from "@/domain/invoice-rules/model";
import { truncateAll } from "@/lib/testing/seed";
import { apiRequest, idParams, sessionCookie } from "@/lib/testing/api";
import { seedReadFixture } from "@/lib/testing/read-fixture";
import { POST as approve } from "@/app/api/v1/invoices/[id]/approve/route";
import { GET as readInvoice } from "@/app/api/v1/invoices/[id]/route";
import { POST as createInvoiceRoute } from "@/app/api/v1/invoices/route";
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

const LEVELS: RuleLevel[] = ["OFF", "WARN", "BLOCK"];
const asStored = (v: unknown) => JSON.parse(JSON.stringify(v)) as unknown;

/** The uk set with one rule changed by hand; every other rule stays good. */
function damaged(key: string, change: (r: Rule) => unknown) {
  const rules = applyTemplate(INVOICE_RULE_TEMPLATES.uk);
  expect(rules.some((r) => r.key === key)).toBe(true);
  return rules.map((r) => (r.key === key ? change(r) : r));
}

const LISTED_FIELD = damaged("uk.due_date", (r) => ({ ...r, level: "BLOCK", check: { ...r.check, fields: [["invoice.dueDate"]] } }));

const DAMAGED: [string, unknown][] = [
  ["a field name that is a list", LISTED_FIELD],
  ["a check kind that is a list", damaged("uk.due_date", (r) => ({ ...r, check: { ...r.check, kind: [r.check.kind] } }))],
  ["a cite that is an object", damaged("uk.due_date", (r) => ({ ...r, source: { ...r.source, cite: { a: 1 } } }))],
  ["a quote that is an object", damaged("uk.due_date", (r) => ({ ...r, source: { ...r.source, quote: { a: 1 } } }))],
  ["a missing cite", damaged("uk.due_date", (r) => ({ ...r, source: { kind: r.source.kind, quote: null } }))],
  ["an unknown source kind", damaged("uk.due_date", (r) => ({ ...r, source: { ...r.source, kind: "ZZZ" } }))],
  ["an empty list", []],
  ["a level above the highest one a field nobody can correct allows", damaged("uk.unit_price", (r) => ({ ...r, level: "BLOCK" }))],
  ["a level on a field the app does not hold", damaged("uk.time_of_supply", (r) => ({ ...r, level: "BLOCK" }))],
  ["the same key twice", [...applyTemplate(INVOICE_RULE_TEMPLATES.uk), applyTemplate(INVOICE_RULE_TEMPLATES.uk)[0]]],
];

async function store(setId: string, rules: unknown) {
  await db.update(invoiceRuleSets).set({ rules }).where(eq(invoiceRuleSets.id, setId));
}

describe("damaged stored rules", () => {
  it.each(DAMAGED)("%s: approval refuses, the invoice stays readable, the rule page gets the sentence", async (_name, rules) => {
    const { f, admin, set } = await brokenSet();
    await store(set.id, rules);
    await db.update(invoices).set({ status: "MATCHED" }).where(eq(invoices.id, f.invoice.id));
    const cookie = await sessionCookie("ADMIN");
    const read = await readInvoice(apiRequest(cookie), idParams(f.invoice.id));
    const readBody = await read.json();
    const page = await runWithToken(null, () => getActiveRuleSet(admin.id)).then(
      () => "readable",
      (e: { code?: string; message?: string }) => `${e.code}: ${e.message}`,
    );
    const approval = await approve(apiRequest(cookie, "POST", {}), idParams(f.invoice.id));
    expect({
      read: read.status,
      ruleCheck: readBody.ruleCheck,
      page,
      approve: approval.status,
      sentence: (await approval.json()).error?.message,
    }).toEqual({ read: 200, ruleCheck: null, page: `INVALID_STATE: ${SENTENCE}`, approve: 409, sentence: SENTENCE });
  });

  it("creating an invoice answers 201 with ruleCheck null and stores it once", async () => {
    const { f, set } = await brokenSet();
    await store(set.id, LISTED_FIELD);
    const body = {
      supplierId: f.supplier.id,
      number: "DAMAGED-1",
      currency: "EUR",
      issueDate: `${f.yearMonth}-15`,
      lines: [{ description: "Consulting", quantity: 1, unitPriceMinor: 100, costCenterId: f.cc.id }],
    };
    const res = await createInvoiceRoute(apiRequest(await sessionCookie("FINANCE"), "POST", body));
    const answer = await res.json();
    expect(await db.select().from(invoices).where(eq(invoices.number, "DAMAGED-1"))).toHaveLength(1);
    expect({ status: res.status, ruleCheck: answer.ruleCheck }).toEqual({ status: 201, ruleCheck: null });
  });
});

describe("sets the app can write stay readable", () => {
  it.each(Object.keys(INVOICE_RULE_TEMPLATES))("template %s, applied as it is", async (key) => {
    const { admin } = await brokenSet();
    await runWithToken(null, () => applyRuleTemplate(key, { replace: true }, admin.id));
    const set = await runWithToken(null, () => getActiveRuleSet(admin.id));
    expect(set?.rules.length).toBe(applyTemplate(INVOICE_RULE_TEMPLATES[key as "uk"]).length);
  });

  it("every rule at every level an edit can store", () => {
    for (const t of Object.values(INVOICE_RULE_TEMPLATES)) {
      for (const rule of applyTemplate(t)) {
        for (const level of LEVELS.slice(0, LEVELS.indexOf(maxLevel(rule)) + 1)) {
          expect(parseStoredRules(asStored([{ ...rule, level }])), `${rule.key} ${level}`).not.toBeNull();
        }
      }
    }
  });

  it("a rule under a key no template has", () => {
    const [rule] = applyTemplate(INVOICE_RULE_TEMPLATES.uk);
    expect(parseStoredRules(asStored([{ ...rule, key: "uk.older_rule" }]))).not.toBeNull();
  });
});
