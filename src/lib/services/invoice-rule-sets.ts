import { eq, max, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { invoiceRuleSets, users } from "@/lib/db/schema";
import { INVOICE_RULE_TEMPLATES } from "@/domain/invoice-rules/templates";
import type { Rule, RuleLevel, RuleTemplate } from "@/domain/invoice-rules/model";
import { applyTemplate, diffFromTemplate, maxLevel, parseRuleEdit, resetAll, resetRule as resetRuleIn, type TemplateDiff } from "@/domain/invoice-rules/rule-set";
import { requireStoredRules } from "./invoice-rules-check";
import { assertSession, audit, DomainError, type Tx } from "./p2p/shared";

const SESSION_ONLY = "The invoice rule set can only be read or changed in a signed-in session, not with an API token";
type Row = typeof invoiceRuleSets.$inferSelect;
type TemplateKey = keyof typeof INVOICE_RULE_TEMPLATES;

export interface RuleView extends Rule {
  maxLevel: RuleLevel;
}
export interface RuleSetView {
  id: string;
  templateKey: string;
  templateVersion: number;
  templateAsOf: string;
  version: number;
  appliedByUserId: string | null;
  appliedAt: Date;
  rules: RuleView[];
  diff: TemplateDiff;
}

const isTemplateKey = (k: unknown): k is TemplateKey => typeof k === "string" && Object.hasOwn(INVOICE_RULE_TEMPLATES, k);
const stored = (row: Row) => requireStoredRules(row.rules);

function present(row: Row): RuleSetView {
  const rules = stored(row);
  const template = INVOICE_RULE_TEMPLATES[row.templateKey as TemplateKey];
  return {
    id: row.id,
    templateKey: row.templateKey,
    templateVersion: row.templateVersion,
    templateAsOf: row.templateAsOf,
    version: row.version,
    appliedByUserId: row.appliedByUserId,
    appliedAt: row.appliedAt,
    rules: rules.map((r) => ({ ...r, maxLevel: maxLevel(r) })),
    diff: diffFromTemplate(rules, template),
  };
}

async function requireRole(tx: Tx, userId: string, roles: readonly string[]) {
  const [u] = await tx.select({ role: users.role }).from(users).where(eq(users.id, userId));
  if (!u || !roles.includes(u.role)) throw new DomainError("FORBIDDEN", `Requires ${roles.join(" or ")} role`);
}

const readGuard = async (tx: Tx, userId: string) => {
  assertSession(SESSION_ONLY);
  await requireRole(tx, userId, ["FINANCE", "ADMIN"]);
};

async function lockActive(tx: Tx): Promise<Row> {
  const [row] = await tx.select().from(invoiceRuleSets).where(eq(invoiceRuleSets.isActive, true)).for("update");
  if (!row) throw new DomainError("NOT_FOUND", "No invoice rule set is active");
  return row;
}

function checkVersion(row: Row, version: unknown) {
  if (!Number.isInteger(version) || (version as number) < 1) throw new DomainError("VALIDATION", "version must be a positive integer");
  if (row.version !== version) throw new DomainError("INVALID_STATE", `The rule set changed since you read it (now version ${row.version}); read it again`);
}

const snap = (r: Rule) => ({ level: r.level, params: r.params, label: r.label });

async function save(tx: Tx, row: Row, rules: Rule[], extra: Partial<Pick<Row, "templateVersion" | "templateAsOf">> = {}) {
  const [next] = await tx
    .update(invoiceRuleSets)
    .set({ ...extra, rules, version: row.version + 1 })
    .where(eq(invoiceRuleSets.id, row.id))
    .returning();
  return next;
}

/** One write on the active set: ADMIN session, row locked, version compared, one audit row. */
async function write(
  actorUserId: string,
  version: unknown,
  change: (row: Row) => { rules: Rule[]; action: string; payload: Record<string, unknown>; extra?: Partial<Pick<Row, "templateVersion" | "templateAsOf">> },
) {
  assertSession(SESSION_ONLY);
  return db.transaction(async (tx) => {
    await requireRole(tx, actorUserId, ["ADMIN"]);
    const row = await lockActive(tx);
    checkVersion(row, version);
    const { rules, action, payload, extra } = change(row);
    const next = await save(tx, row, rules, extra);
    await audit(tx, "invoice_rule_set", row.id, action, actorUserId, payload);
    return present(next);
  });
}

function findRule(row: Row, ruleKey: string): Rule {
  const rule = stored(row).find((r) => r.key === ruleKey);
  if (!rule) throw new DomainError("NOT_FOUND", `No rule ${ruleKey} in the active set`);
  return rule;
}

export async function listRuleTemplates(actorUserId: string) {
  assertSession(SESSION_ONLY);
  await db.transaction((tx) => readGuard(tx, actorUserId));
  return Object.values(INVOICE_RULE_TEMPLATES).map((t: RuleTemplate) => ({
    key: t.key,
    version: t.version,
    asOf: t.asOf,
    title: t.title,
    sources: t.sources,
    leftToUser: t.leftToUser,
    rules: applyTemplate(t).map((r) => ({ ...r, maxLevel: maxLevel(r) })),
  }));
}

export async function getActiveRuleSet(actorUserId: string): Promise<RuleSetView | null> {
  assertSession(SESSION_ONLY);
  return db.transaction(async (tx) => {
    await readGuard(tx, actorUserId);
    const [row] = await tx.select().from(invoiceRuleSets).where(eq(invoiceRuleSets.isActive, true));
    return row ? present(row) : null;
  });
}

export async function applyRuleTemplate(templateKey: unknown, opts: { replace?: unknown }, actorUserId: string): Promise<RuleSetView> {
  assertSession(SESSION_ONLY);
  return db.transaction(async (tx) => {
    await requireRole(tx, actorUserId, ["ADMIN"]);
    if (!isTemplateKey(templateKey)) throw new DomainError("VALIDATION", "templateKey must be eu, uk or us");
    if (opts.replace !== undefined && typeof opts.replace !== "boolean") throw new DomainError("VALIDATION", "replace must be true or false");
    const template = INVOICE_RULE_TEMPLATES[templateKey];
    const templateVersion = Number(template.version);
    if (!Number.isInteger(templateVersion)) throw new Error(`Template ${templateKey} has no integer version`);
    // Serialises applies: two at the same moment cannot both pass the check below.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('invoice_rule_sets'))`);
    const [current] = await tx.select().from(invoiceRuleSets).where(eq(invoiceRuleSets.isActive, true)).for("update");
    if (current && !opts.replace) throw new DomainError("INVALID_STATE", "A rule set is already active; apply with replace to swap it");
    if (current) {
      await tx
        .update(invoiceRuleSets)
        .set({ isActive: null, deactivatedAt: sql`now()`, deactivatedByUserId: actorUserId })
        .where(eq(invoiceRuleSets.id, current.id));
    }
    // A version number is never reused across sets: a stale edit from an old set must not match the new one.
    const [{ top }] = await tx.select({ top: max(invoiceRuleSets.version) }).from(invoiceRuleSets);
    const [row] = await tx
      .insert(invoiceRuleSets)
      .values({
        version: (top ?? 0) + 1,
        templateKey,
        templateVersion,
        templateAsOf: template.asOf,
        rules: applyTemplate(template),
        appliedByUserId: actorUserId,
        isActive: true,
      })
      .returning();
    await audit(tx, "invoice_rule_set", row.id, "APPLIED", actorUserId, { templateKey, templateVersion, replacedSetId: current?.id ?? null });
    return present(row);
  });
}

export interface RuleEdit {
  version: unknown;
  level?: unknown;
  params?: unknown;
  label?: unknown;
}

export async function editRule(ruleKey: string, input: RuleEdit, actorUserId: string): Promise<RuleSetView> {
  assertSession(SESSION_ONLY);
  if (typeof input !== "object" || input === null || Array.isArray(input)) throw new DomainError("VALIDATION", "The body must be an object");
  const { version, ...edit } = input;
  if (Object.keys(edit).length === 0) throw new DomainError("VALIDATION", "Nothing to change: send level, params or label");
  return write(actorUserId, version, (row) => {
    const current = findRule(row, ruleKey);
    const parsed = parseRuleEdit(edit, current);
    if (!parsed.ok) throw new DomainError("VALIDATION", `The edit is refused: ${parsed.errors.map((e) => `${e.field} ${e.message}`).join("; ")}`, parsed.errors);
    const rules = stored(row).map((r) => (r.key === ruleKey ? parsed.rule : r));
    return { rules, action: "RULE_CHANGED", payload: { ruleKey, old: snap(current), new: snap(parsed.rule) } };
  });
}

export async function resetRule(ruleKey: string, input: { version: unknown }, actorUserId: string): Promise<RuleSetView> {
  return write(actorUserId, input?.version, (row) => {
    const current = findRule(row, ruleKey);
    const template = INVOICE_RULE_TEMPLATES[row.templateKey as TemplateKey];
    if (!template.rules.some((r) => r.key === ruleKey)) throw new DomainError("NOT_FOUND", `The template has no rule ${ruleKey}`);
    const rules = resetRuleIn(stored(row), template, ruleKey);
    const fresh = rules.find((r) => r.key === ruleKey)!;
    return { rules, action: "RULE_RESET", payload: { ruleKey, old: snap(current), new: snap(fresh) } };
  });
}

export async function resetRuleSet(input: { version: unknown }, actorUserId: string): Promise<RuleSetView> {
  return write(actorUserId, input?.version, (row) => {
    const template = INVOICE_RULE_TEMPLATES[row.templateKey as TemplateKey];
    const rules = resetAll(template);
    const before = new Map(stored(row).map((r) => [r.key, r]));
    const differs = new Set(diffFromTemplate(stored(row), template).changed.map((c) => c.key));
    const changed = rules.filter((r) => differs.has(r.key)).map((r) => ({ ruleKey: r.key, old: snap(before.get(r.key)!), new: snap(r) }));
    const diff = diffFromTemplate(stored(row), template);
    const extra = { templateVersion: Number(template.version), templateAsOf: template.asOf };
    return { rules, action: "SET_RESET", payload: { changed, added: diff.missing, removed: diff.extra }, extra };
  });
}

export async function turnOffRuleSet(actorUserId: string): Promise<{ id: string; templateKey: string }> {
  assertSession(SESSION_ONLY);
  return db.transaction(async (tx) => {
    await requireRole(tx, actorUserId, ["ADMIN"]);
    const row = await lockActive(tx);
    await tx
      .update(invoiceRuleSets)
      .set({ isActive: null, deactivatedAt: sql`now()`, deactivatedByUserId: actorUserId })
      .where(eq(invoiceRuleSets.id, row.id));
    await audit(tx, "invoice_rule_set", row.id, "TURNED_OFF", actorUserId, { templateKey: row.templateKey });
    return { id: row.id, templateKey: row.templateKey };
  });
}
