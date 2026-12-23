import { asc, eq, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { invoiceLines, invoiceRuleSets, invoices, poLines } from "@/lib/db/schema";
import { billingNetMinor } from "@/domain/invoice-tax";
import { evaluateRules } from "@/domain/invoice-rules/evaluate";
import { FACT_FIELDS, type InvoiceFacts, type InvoiceLineFacts, type Rule } from "@/domain/invoice-rules/model";
import { CHECKS } from "@/domain/invoice-rules/checks";
import { parseRuleEdit } from "@/domain/invoice-rules/rule-set";
import { todayIso } from "@/lib/timezone";
import { DomainError, type Tx } from "./p2p/shared";

type Executor = Tx | typeof db;

export interface RuleCheck {
  ruleSet: { id: string; templateKey: string; templateVersion: number };
  blocked: boolean;
  results: { key: string; level: "WARN" | "BLOCK"; label: string; lines?: number[] }[];
}

export const MALFORMED_RULES =
  "The stored invoice rules cannot be read. An administrator must turn the rule set off or apply a template again.";

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

const isTextOrNull = (v: unknown) => v === null || typeof v === "string";

function isRule(v: unknown): v is Rule {
  if (!isRecord(v) || typeof v.key !== "string" || typeof v.label !== "string") return false;
  const { check, source } = v;
  if (!isRecord(source) || !["LAW", "GUIDANCE", "PRACTICE"].includes(source.kind as string)) return false;
  if (!isTextOrNull(source.cite) || !isTextOrNull(source.quote)) return false;
  if (!isRecord(check) || typeof check.kind !== "string" || !Object.hasOwn(CHECKS, check.kind)) return false;
  const { fields } = check;
  if (!Array.isArray(fields) || fields.length === 0) return false;
  if (!fields.every((f) => typeof f === "string" && Object.hasOwn(FACT_FIELDS, f))) return false;
  // level and params by the rules an edit has to pass; a template label may be longer than an edited one may be
  return parseRuleEdit({ level: v.level, params: v.params }, v as unknown as Rule).ok;
}

/**
 * The `rules` column is jsonb: null when it does not hold a list of rules. No template is empty and no route removes
 * a rule, so an empty list is damage: read as good, it would let every invoice pass. An unknown key is fine, a set of
 * an older template can hold one.
 */
export function parseStoredRules(value: unknown): Rule[] | null {
  if (!Array.isArray(value) || value.length === 0 || !value.every(isRule)) return null;
  return new Set(value.map((r) => r.key)).size === value.length ? value : null;
}

export function requireStoredRules(value: unknown): Rule[] {
  const rules = parseStoredRules(value);
  if (!rules) throw new DomainError("INVALID_STATE", MALFORMED_RULES, { rule: "INVOICE_RULES_MALFORMED" });
  return rules;
}

/** The invoice columns the facts need. */
export interface CheckedInvoice {
  kind: string;
  status: string;
  number: string;
  issueDate: string | null;
  dueDate: string | null;
  currency: string;
  statedTaxMinor: number | null;
}

/** One SELECT: the active rule set row, or null. */
export async function loadActiveRules(executor: Executor) {
  const [row] = await executor.select().from(invoiceRuleSets).where(eq(invoiceRuleSets.isActive, true));
  return row ?? null;
}

export function toInvoiceFacts(invoice: CheckedInvoice, lines: InvoiceLineFacts[], today: string): InvoiceFacts {
  return {
    number: invoice.number,
    issueDate: invoice.issueDate,
    dueDate: invoice.dueDate,
    currency: invoice.currency,
    statedTaxMinor: invoice.statedTaxMinor,
    today,
    lines,
  };
}

/** Null when no set is active or the document is not an invoice that is still open. Nothing is stored. */
export async function ruleCheckFor(
  executor: Executor,
  invoice: CheckedInvoice,
  lines: InvoiceLineFacts[] | (() => Promise<InvoiceLineFacts[]>),
  today: string = todayIso(),
): Promise<RuleCheck | null> {
  if (invoice.kind !== "INVOICE" || ["APPROVED", "REJECTED", "VOIDED"].includes(invoice.status)) return null;
  const set = await loadActiveRules(executor);
  if (!set) return null;
  // Display only: a broken set must not make a read, or the answer to a committed write, fail. Approval refuses it.
  const rules = parseStoredRules(set.rules);
  if (!rules) return null;
  const facts = toInvoiceFacts(invoice, typeof lines === "function" ? await lines() : lines, today);
  const { failed, blocked } = evaluateRules(rules, facts);
  return {
    ruleSet: { id: set.id, templateKey: set.templateKey, templateVersion: set.templateVersion },
    blocked,
    results: failed.map((f) => ({ key: f.key, level: f.level as "WARN" | "BLOCK", label: f.label, ...(f.lines ? { lines: f.lines } : {}) })),
  };
}

async function loadLines(executor: Executor, invoiceId: string): Promise<InvoiceLineFacts[]> {
  const rows = await executor
    .select({ l: invoiceLines, kind: poLines.kind, poDescription: poLines.description })
    .from(invoiceLines)
    .leftJoin(poLines, eq(poLines.id, invoiceLines.poLineId))
    .where(eq(invoiceLines.invoiceId, invoiceId))
    // same order as getInvoice in reads.ts, so line numbers equal the page
    .orderBy(sql`COALESCE(${invoiceLines.description}, ${poLines.description})`, asc(invoiceLines.id));
  return rows.map(({ l, kind, poDescription }) => ({
    description: l.description ?? poDescription,
    quantity: l.quantity,
    unitPriceMinor: l.unitPriceMinor,
    amountMinor: billingNetMinor({ kind, quantity: l.quantity, unitPriceMinor: l.unitPriceMinor, amountMinor: l.amountMinor }),
    taxRateBps: l.taxRateBps,
  }));
}

/** The check for one stored invoice, for the create and match answers. */
export async function ruleCheckForInvoice(executor: Executor, invoice: CheckedInvoice & { id: string }) {
  return ruleCheckFor(executor, invoice, () => loadLines(executor, invoice.id));
}

/** Same, from an id: reads the invoice row only when a rule set is active (one query otherwise). */
export async function ruleCheckForInvoiceId(executor: Executor, id: string) {
  if (!(await loadActiveRules(executor))) return null;
  const [invoice] = await executor.select().from(invoices).where(eq(invoices.id, id));
  return invoice ? ruleCheckForInvoice(executor, invoice) : null;
}

/** Call under the invoice row lock, before anything that sets APPROVED or decides a step. */
export async function assertNotBlocked(tx: Tx, invoice: CheckedInvoice & { id: string }) {
  const set = await loadActiveRules(tx);
  if (!set) return;
  const { failed, blocked } = evaluateRules(requireStoredRules(set.rules), toInvoiceFacts(invoice, await loadLines(tx, invoice.id), todayIso()));
  if (!blocked) return;
  const hit = failed.filter((f) => f.level === "BLOCK");
  throw new DomainError("INVALID_STATE", `INVOICE_RULE_BLOCK: ${hit.map((h) => `${h.key} (${h.label})`).join("; ")}`, {
    rule: "INVOICE_RULE_BLOCK",
    ruleKeys: hit.map((h) => h.key),
  });
}
