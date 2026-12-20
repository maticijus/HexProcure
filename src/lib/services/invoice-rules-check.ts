import { asc, eq, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { invoiceLines, invoiceRuleSets, invoices, poLines } from "@/lib/db/schema";
import { billingNetMinor } from "@/domain/invoice-tax";
import { evaluateRules } from "@/domain/invoice-rules/evaluate";
import type { InvoiceFacts, InvoiceLineFacts, Rule } from "@/domain/invoice-rules/model";
import { todayIso } from "@/lib/timezone";
import { DomainError, type Tx } from "./p2p/shared";

type Executor = Tx | typeof db;

export interface RuleCheck {
  ruleSet: { id: string; templateKey: string; templateVersion: number };
  blocked: boolean;
  results: { key: string; level: "WARN" | "BLOCK"; label: string; lines?: number[] }[];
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
  const facts = toInvoiceFacts(invoice, typeof lines === "function" ? await lines() : lines, today);
  const { failed, blocked } = evaluateRules(set.rules as Rule[], facts);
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
  const { failed, blocked } = evaluateRules(set.rules as Rule[], toInvoiceFacts(invoice, await loadLines(tx, invoice.id), todayIso()));
  if (!blocked) return;
  const hit = failed.filter((f) => f.level === "BLOCK");
  throw new DomainError("INVALID_STATE", `INVOICE_RULE_BLOCK: ${hit.map((h) => `${h.key} (${h.label})`).join("; ")}`, {
    rule: "INVOICE_RULE_BLOCK",
    ruleKeys: hit.map((h) => h.key),
  });
}
