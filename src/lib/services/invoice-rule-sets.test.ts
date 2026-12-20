import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import { db, pool } from "@/lib/db";
import { auditEvents, invoiceRuleSets, users } from "@/lib/db/schema";
import { seedOrg, truncateAll } from "@/lib/testing/seed";
import { runWithToken } from "@/lib/services/actor-context";
import { INVOICE_RULE_TEMPLATES } from "@/domain/invoice-rules/templates";
import { en } from "@/lib/i18n/en";
import { locales } from "@/lib/i18n";
import { FACT_FIELDS } from "@/domain/invoice-rules/model";
import { maxLevel } from "@/domain/invoice-rules/rule-set";
import type { Rule } from "@/domain/invoice-rules/model";
import {
  applyRuleTemplate,
  editRule,
  getActiveRuleSet,
  listRuleTemplates,
  resetRule,
  resetRuleSet,
  turnOffRuleSet,
} from "./invoice-rule-sets";

beforeEach(truncateAll);
afterAll(() => pool.end());

async function actors() {
  const o = await seedOrg();
  const [admin] = await db.insert(users).values({ name: "Ada", email: `ada-${crypto.randomUUID()}@hex.test`, role: "ADMIN" }).returning();
  return { admin: admin.id, finance: o.finance.id, requester: o.requester.id, manager: o.manager.id };
}

const bot = { id: crypto.randomUUID(), kind: "api", label: "bot" };
const code = (p: Promise<unknown>) => p.then(() => "OK", (e: { code?: string }) => e.code ?? "THROWN");
const audits = (entityId: string) => db.select().from(auditEvents).where(and(eq(auditEvents.entityType, "invoice_rule_set"), eq(auditEvents.entityId, entityId)));

describe("invoice rule sets", () => {
  it("an ADMIN applies a template and the copy holds every rule", async () => {
    const a = await actors();
    const set = await applyRuleTemplate("uk", { replace: false }, a.admin);
    expect(set.templateKey).toBe("uk");
    expect(set.templateVersion).toBe(1);
    expect(set.rules.map((r) => r.key)).toEqual(INVOICE_RULE_TEMPLATES.uk.rules.map((r) => r.key));
    expect(set.version).toBe(1);
    expect((await getActiveRuleSet(a.admin))?.id).toBe(set.id);
  });

  it("a rule that needs a field is stored OFF", async () => {
    const a = await actors();
    const set = await applyRuleTemplate("uk", { replace: false }, a.admin);
    const r = set.rules.find((x) => x.key === "uk.time_of_supply")!;
    expect(r.level).toBe("OFF");
    expect(r.maxLevel).toBe("OFF");
  });

  it("a second apply without replace is refused", async () => {
    const a = await actors();
    await applyRuleTemplate("uk", { replace: false }, a.admin);
    expect(await code(applyRuleTemplate("eu", { replace: false }, a.admin))).toBe("INVALID_STATE");
  });

  it("an unknown template key is VALIDATION", async () => {
    const a = await actors();
    expect(await code(applyRuleTemplate("xx", { replace: false }, a.admin))).toBe("VALIDATION");
  });

  it("a replace turns the old set off and keeps its row", async () => {
    const a = await actors();
    const first = await applyRuleTemplate("uk", { replace: false }, a.admin);
    const second = await applyRuleTemplate("eu", { replace: true }, a.admin);
    const rows = await db.select().from(invoiceRuleSets);
    expect(rows).toHaveLength(2);
    const old = rows.find((r) => r.id === first.id)!;
    expect(old.isActive).toBeNull();
    expect(old.deactivatedAt).not.toBeNull();
    expect(old.deactivatedByUserId).toBe(a.admin);
    expect((await getActiveRuleSet(a.admin))?.id).toBe(second.id);
    const [ev] = (await audits(second.id)).filter((e) => e.action === "APPLIED");
    expect(ev.payload).toEqual({ templateKey: "eu", templateVersion: 1, replacedSetId: first.id });
  });

  it("two applies at the same moment leave one active row", async () => {
    const a = await actors();
    const res = await Promise.all([
      code(applyRuleTemplate("uk", { replace: false }, a.admin)),
      code(applyRuleTemplate("eu", { replace: false }, a.admin)),
    ]);
    expect(res.sort()).toEqual(["INVALID_STATE", "OK"]);
    expect(await db.select().from(invoiceRuleSets).where(eq(invoiceRuleSets.isActive, true))).toHaveLength(1);
  });

  it("the database refuses two active sets", async () => {
    const a = await actors();
    const row = { templateKey: "uk", templateVersion: 1, templateAsOf: "2026-12-19", rules: [], isActive: true, appliedByUserId: a.admin };
    await db.insert(invoiceRuleSets).values(row);
    await expect(db.insert(invoiceRuleSets).values(row)).rejects.toThrow();
  });

  it("the database refuses is_active false and a half-set deactivation", async () => {
    const a = await actors();
    const row = { templateKey: "uk", templateVersion: 1, templateAsOf: "2026-12-19", rules: [] };
    await expect(db.insert(invoiceRuleSets).values({ ...row, isActive: false })).rejects.toThrow();
    await expect(db.insert(invoiceRuleSets).values({ ...row, isActive: null })).rejects.toThrow();
    await expect(db.insert(invoiceRuleSets).values({ ...row, templateKey: "fr", isActive: true })).rejects.toThrow();
    await expect(db.insert(invoiceRuleSets).values({ ...row, isActive: null, deactivatedAt: new Date() })).rejects.toThrow();
    await db.insert(invoiceRuleSets).values({ ...row, isActive: null, deactivatedAt: new Date(), deactivatedByUserId: a.admin });
  });

  it("FINANCE reads the active set and cannot change it", async () => {
    const a = await actors();
    const set = await applyRuleTemplate("uk", { replace: false }, a.admin);
    expect((await getActiveRuleSet(a.finance))?.id).toBe(set.id);
    expect((await listRuleTemplates(a.finance)).map((t) => t.key)).toEqual(["eu", "uk", "us"]);
    expect(await code(applyRuleTemplate("eu", { replace: true }, a.finance))).toBe("FORBIDDEN");
    expect(await code(editRule("uk.due_date", { version: 1, level: "WARN" }, a.finance))).toBe("FORBIDDEN");
    expect(await code(resetRule("uk.due_date", { version: 1 }, a.finance))).toBe("FORBIDDEN");
    expect(await code(resetRuleSet({ version: 1 }, a.finance))).toBe("FORBIDDEN");
    expect(await code(turnOffRuleSet(a.finance))).toBe("FORBIDDEN");
  });

  it("a REQUESTER cannot read the rule set", async () => {
    const a = await actors();
    for (const who of [a.requester, a.manager]) {
      expect(await code(getActiveRuleSet(who))).toBe("FORBIDDEN");
      expect(await code(listRuleTemplates(who))).toBe("FORBIDDEN");
    }
  });

  it("an API token is refused on every service function", async () => {
    const a = await actors();
    await applyRuleTemplate("uk", { replace: false }, a.admin);
    const calls = [
      () => listRuleTemplates(a.admin),
      () => getActiveRuleSet(a.admin),
      () => applyRuleTemplate("uk", { replace: true }, a.admin),
      () => editRule("uk.due_date", { version: 1, level: "BLOCK" }, a.admin),
      () => resetRule("uk.due_date", { version: 1 }, a.admin),
      () => resetRuleSet({ version: 1 }, a.admin),
      () => turnOffRuleSet(a.admin),
    ];
    for (const call of calls) expect(await runWithToken(bot, () => code(call()))).toBe("FORBIDDEN");
    expect((await getActiveRuleSet(a.admin))?.version).toBe(1);
  });

  it("an edit changes level, params and label and bumps the version", async () => {
    const a = await actors();
    await applyRuleTemplate("uk", { replace: false }, a.admin);
    const set = await editRule("uk.due_date", { version: 1, level: "BLOCK", label: "  Due date set  " }, a.admin);
    expect(set.version).toBe(2);
    const r = set.rules.find((x) => x.key === "uk.due_date")!;
    expect(r.level).toBe("BLOCK");
    expect(r.label).toBe("Due date set");
    const diff = set.diff.changed.find((c) => c.key === "uk.due_date")!;
    expect(diff.members.level).toBe("WARN");
    const rates = await editRule("uk.allowed_rates", { version: 2, params: { allowedRatesBps: [2000] } }, a.admin);
    expect(rates.rules.find((x) => x.key === "uk.allowed_rates")!.params).toEqual({ allowedRatesBps: [2000] });
  });

  it("an edit with a stale version is refused", async () => {
    const a = await actors();
    await applyRuleTemplate("uk", { replace: false }, a.admin);
    await editRule("uk.due_date", { version: 1, level: "BLOCK" }, a.admin);
    expect(await code(editRule("uk.due_date", { version: 1, level: "WARN" }, a.admin))).toBe("INVALID_STATE");
    expect((await getActiveRuleSet(a.admin))!.rules.find((x) => x.key === "uk.due_date")!.level).toBe("BLOCK");
  });

  it("a missing or non-integer version is VALIDATION", async () => {
    const a = await actors();
    await applyRuleTemplate("uk", { replace: false }, a.admin);
    expect(await code(editRule("uk.due_date", { level: "WARN" } as never, a.admin))).toBe("VALIDATION");
    expect(await code(editRule("uk.due_date", { version: 1.5, level: "WARN" }, a.admin))).toBe("VALIDATION");
    expect(await code(resetRule("uk.due_date", { version: "1" as never }, a.admin))).toBe("VALIDATION");
  });

  it("BLOCK is refused for a rule whose field cannot be corrected", async () => {
    const a = await actors();
    await applyRuleTemplate("uk", { replace: false }, a.admin);
    const err = await editRule("uk.unit_price", { version: 1, level: "BLOCK" }, a.admin).catch((e) => e);
    expect(err.code).toBe("VALIDATION");
    expect(JSON.stringify(err.details)).toMatch(/level/);
    expect((await getActiveRuleSet(a.admin))!.version).toBe(1);
  });

  it("a level other than OFF is refused for a rule that needs a field", async () => {
    const a = await actors();
    await applyRuleTemplate("uk", { replace: false }, a.admin);
    expect(await code(editRule("uk.time_of_supply", { version: 1, level: "WARN" }, a.admin))).toBe("VALIDATION");
    expect(await code(editRule("uk.time_of_supply", { version: 1, level: "OFF" }, a.admin))).toBe("OK");
  });

  it("an unknown parameter and an unknown member are refused", async () => {
    const a = await actors();
    await applyRuleTemplate("uk", { replace: false }, a.admin);
    expect(await code(editRule("uk.allowed_rates", { version: 1, params: { bogus: 1 } }, a.admin))).toBe("VALIDATION");
    expect(await code(editRule("uk.allowed_rates", { version: 1, key: "x" } as never, a.admin))).toBe("VALIDATION");
    expect(await code(editRule("uk.allowed_rates", { version: 1, source: {} } as never, a.admin))).toBe("VALIDATION");
    expect(await code(editRule("uk.allowed_rates", { version: 1 }, a.admin))).toBe("VALIDATION");
  });

  it("an unknown rule key and no active set are NOT_FOUND", async () => {
    const a = await actors();
    expect(await code(editRule("uk.due_date", { version: 1, level: "WARN" }, a.admin))).toBe("NOT_FOUND");
    expect(await code(resetRuleSet({ version: 1 }, a.admin))).toBe("NOT_FOUND");
    expect(await code(turnOffRuleSet(a.admin))).toBe("NOT_FOUND");
    expect(await getActiveRuleSet(a.admin)).toBeNull();
    await applyRuleTemplate("uk", { replace: false }, a.admin);
    expect(await code(editRule("uk.nope", { version: 1, level: "WARN" }, a.admin))).toBe("NOT_FOUND");
    expect(await code(resetRule("uk.nope", { version: 1 }, a.admin))).toBe("NOT_FOUND");
  });

  it("every change writes one audit row with the old and the new value", async () => {
    const a = await actors();
    const set = await applyRuleTemplate("uk", { replace: false }, a.admin);
    await editRule("uk.due_date", { version: 1, level: "BLOCK" }, a.admin);
    const rows = (await audits(set.id)).filter((e) => e.action === "RULE_CHANGED");
    expect(rows).toHaveLength(1);
    const p = rows[0].payload as { ruleKey: string; old: Record<string, unknown>; new: Record<string, unknown> };
    expect(p.ruleKey).toBe("uk.due_date");
    expect(p.old.level).toBe("WARN");
    expect(p.new.level).toBe("BLOCK");
    expect(Object.keys(p.old).sort()).toEqual(["label", "level", "params"]);
    expect(rows[0].actorUserId).toBe(a.admin);
  });

  it("a refused change writes no audit row", async () => {
    const a = await actors();
    const set = await applyRuleTemplate("uk", { replace: false }, a.admin);
    await editRule("uk.unit_price", { version: 1, level: "BLOCK" }, a.admin).catch(() => {});
    expect(await audits(set.id)).toHaveLength(1);
  });

  it("reset of one rule returns it to the template", async () => {
    const a = await actors();
    const set = await applyRuleTemplate("uk", { replace: false }, a.admin);
    await editRule("uk.due_date", { version: 1, level: "BLOCK", label: "mine" }, a.admin);
    const back = await resetRule("uk.due_date", { version: 2 }, a.admin);
    const tpl = INVOICE_RULE_TEMPLATES.uk.rules.find((r) => r.key === "uk.due_date")!;
    const r = back.rules.find((x) => x.key === "uk.due_date")!;
    expect(r.level).toBe(tpl.level);
    expect(r.label).toBe(tpl.label);
    expect(back.version).toBe(3);
    const ev = (await audits(set.id)).find((e) => e.action === "RULE_RESET")!;
    expect((ev.payload as { new: { level: string } }).new.level).toBe(tpl.level);
  });

  it("reset of all rules writes SET_RESET with the changed rules", async () => {
    const a = await actors();
    const set = await applyRuleTemplate("uk", { replace: false }, a.admin);
    await editRule("uk.due_date", { version: 1, level: "BLOCK" }, a.admin);
    await editRule("uk.issue_date", { version: 2, level: "BLOCK" }, a.admin);
    const back = await resetRuleSet({ version: 3 }, a.admin);
    expect(back.diff.changed).toEqual([]);
    expect(back.version).toBe(4);
    const ev = (await audits(set.id)).find((e) => e.action === "SET_RESET")!;
    const changed = (ev.payload as { changed: { ruleKey: string }[] }).changed;
    expect(changed.map((c) => c.ruleKey).sort()).toEqual(["uk.due_date", "uk.issue_date"]);
  });

  it("a version number is never reused across sets", async () => {
    const a = await actors();
    const first = await applyRuleTemplate("uk", { replace: false }, a.admin);
    await editRule("uk.due_date", { version: first.version, level: "BLOCK" }, a.admin);
    const old = await editRule("uk.issue_date", { version: 2, level: "BLOCK" }, a.admin);
    expect(old.version).toBe(3);
    const second = await applyRuleTemplate("eu", { replace: true }, a.admin);
    expect(second.version).toBe(4);
    const ruleKey = second.rules.find((r) => r.level !== "OFF")!.key;
    expect(await code(editRule(ruleKey, { version: old.version, level: "WARN" }, a.admin))).toBe("INVALID_STATE");
    expect((await editRule(ruleKey, { version: second.version, level: "WARN" }, a.admin)).version).toBe(5);
  });

  it("reset of all rules brings back a removed rule and names it in added", async () => {
    const a = await actors();
    const set = await applyRuleTemplate("uk", { replace: false }, a.admin);
    await db.update(invoiceRuleSets).set({ rules: set.rules.filter((r) => r.key !== "uk.due_date"), templateVersion: 0, templateAsOf: "2020-01-01" }).where(eq(invoiceRuleSets.id, set.id));
    const back = await resetRuleSet({ version: 1 }, a.admin);
    expect(back.rules.some((r) => r.key === "uk.due_date")).toBe(true);
    expect(back.templateVersion).toBe(Number(INVOICE_RULE_TEMPLATES.uk.version));
    expect(back.templateAsOf).toBe(INVOICE_RULE_TEMPLATES.uk.asOf);
    const ev = (await audits(set.id)).find((e) => e.action === "SET_RESET")!;
    const p = ev.payload as { changed: unknown[]; added: string[]; removed: string[] };
    expect(p.added).toEqual(["uk.due_date"]);
    expect(p.removed).toEqual([]);
    expect(p.changed).toEqual([]);
  });

  it("turn off leaves no active set and keeps the row", async () => {
    const a = await actors();
    const set = await applyRuleTemplate("uk", { replace: false }, a.admin);
    await turnOffRuleSet(a.admin);
    expect(await getActiveRuleSet(a.admin)).toBeNull();
    const [row] = await db.select().from(invoiceRuleSets).where(eq(invoiceRuleSets.id, set.id));
    expect(row.isActive).toBeNull();
    expect(row.deactivatedByUserId).toBe(a.admin);
    const ev = (await audits(set.id)).find((e) => e.action === "TURNED_OFF")!;
    expect(ev.payload).toEqual({ templateKey: "uk" });
    // a new apply works after turn off
    expect((await applyRuleTemplate("eu", { replace: false }, a.admin)).templateKey).toBe("eu");
  });

  it("the stored levels never exceed maxLevel", async () => {
    const a = await actors();
    const set = await applyRuleTemplate("us", { replace: false }, a.admin);
    const stored = (await db.select().from(invoiceRuleSets).where(eq(invoiceRuleSets.id, set.id)))[0].rules as Rule[];
    const order = ["OFF", "WARN", "BLOCK"];
    for (const r of stored) expect(order.indexOf(r.level)).toBeLessThanOrEqual(order.indexOf(maxLevel(r)));
    expect(await db.execute(sql`select 1`)).toBeTruthy();
  });
});

describe("invoice rules catalog", () => {
  it("the pirate disclaimer is the English sentence", () => {
    expect(en["invoice_rules.disclaimer"]).toMatch(/not tax or legal advice/);
    expect(locales.pirate.messages["invoice_rules.disclaimer"]).toBe(en["invoice_rules.disclaimer"]);
  });

  it("the disclaimer holds no apostrophe, ampersand or angle bracket", () => {
    expect(en["invoice_rules.disclaimer"]).not.toMatch(/['\u2019&<>]/);
  });

  it("every level, source kind, outcome and fact field has a name", () => {
    const keys = [
      ...["OFF", "WARN", "BLOCK"].map((l) => `invoice_rules.level.${l}`),
      ...["LAW", "GUIDANCE", "PRACTICE"].map((k) => `invoice_rules.source.${k}`),
      ...["PASS", "FAIL", "NOT_CONFIGURED", "NOT_APPLICABLE", "NOT_CHECKED"].map((o) => `invoice_rules.outcome.${o}`),
      ...Object.keys(FACT_FIELDS).map((f) => `invoice_rules.field.${f}`),
    ];
    for (const k of keys) {
      expect((en as Record<string, string>)[k], k).toBeTruthy();
      expect((locales.pirate.messages as Record<string, string>)[k], k).toBeTruthy();
    }
  });
});
