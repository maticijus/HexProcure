import { and, desc, eq, isNotNull } from "drizzle-orm";
import { db } from "@/lib/db";
import { attachments, invoiceRuleSets } from "@/lib/db/schema";
import type { FactField, Rule } from "@/domain/invoice-rules/model";
import { joinSentences, type StoredEInvoiceCheck, type StoredEInvoiceCheckWithSentences } from "./einvoice-check";

/** The stored file check of the newest attachment of the invoice that has one, with sentences joined; or null. */
export async function newestEInvoiceCheck(invoiceId: string): Promise<StoredEInvoiceCheckWithSentences | null> {
  const [row] = await db
    .select({ check: attachments.einvoiceCheck })
    .from(attachments)
    .where(and(eq(attachments.entityType, "invoice"), eq(attachments.entityId, invoiceId), isNotNull(attachments.einvoiceCheck)))
    .orderBy(desc(attachments.createdAt), desc(attachments.id))
    .limit(1);
  return row?.check ? joinSentences(row.check as StoredEInvoiceCheck) : null;
}

/** The fields each rule of the active rule set reads, by rule key: the link to the file check needs them. */
export async function ruleFieldsByKey(ruleSetId: string): Promise<Record<string, FactField[]>> {
  const [row] = await db.select({ rules: invoiceRuleSets.rules }).from(invoiceRuleSets).where(eq(invoiceRuleSets.id, ruleSetId));
  return Object.fromEntries(((row?.rules ?? []) as Rule[]).map((r) => [r.key, r.check.fields]));
}
