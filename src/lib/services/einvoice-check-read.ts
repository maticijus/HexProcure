import { and, desc, eq, isNotNull } from "drizzle-orm";
import { db } from "@/lib/db";
import { attachments, invoiceRuleSets, users } from "@/lib/db/schema";
import type { FactField } from "@/domain/invoice-rules/model";
import { currentTokenAttribution } from "./actor-context";
import { parseStoredRules } from "./invoice-rules-check";
import { joinSentences, type StoredEInvoiceCheck, type StoredEInvoiceCheckWithSentences } from "./einvoice-check";

/** Which attachment a result comes from: anyone who may attach to an invoice can set it, so the page names it. */
export interface EInvoiceCheckSource {
  filename: string;
  /** Null for an API token: a person's name is shown in a session only. */
  uploadedBy: string | null;
  uploadedAt: Date;
}

export type InvoiceEInvoiceCheck = StoredEInvoiceCheckWithSentences & { source: EInvoiceCheckSource };

/** The stored file check of the newest attachment of the invoice that has one, with sentences joined and its source; or null. */
export async function newestEInvoiceCheck(invoiceId: string): Promise<InvoiceEInvoiceCheck | null> {
  const [row] = await db
    .select({ check: attachments.einvoiceCheck, filename: attachments.filename, uploadedBy: users.name, uploadedAt: attachments.createdAt })
    .from(attachments)
    .leftJoin(users, eq(users.id, attachments.uploadedByUserId))
    .where(and(eq(attachments.entityType, "invoice"), eq(attachments.entityId, invoiceId), isNotNull(attachments.einvoiceCheck)))
    .orderBy(desc(attachments.createdAt), desc(attachments.id))
    .limit(1);
  if (!row?.check) return null;
  return { ...joinSentences(row.check as StoredEInvoiceCheck), source: { filename: row.filename, uploadedBy: currentTokenAttribution() ? null : row.uploadedBy, uploadedAt: row.uploadedAt } };
}

/** The fields each rule of the active rule set reads, by rule key: the link to the file check needs them. */
export async function ruleFieldsByKey(ruleSetId: string): Promise<Record<string, FactField[]>> {
  const [row] = await db.select({ rules: invoiceRuleSets.rules }).from(invoiceRuleSets).where(eq(invoiceRuleSets.id, ruleSetId));
  return Object.fromEntries((parseStoredRules(row?.rules) ?? []).map((r) => [r.key, r.check.fields]));
}
