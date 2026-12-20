import { and, desc, eq, isNotNull } from "drizzle-orm";
import { db } from "@/lib/db";
import { attachments } from "@/lib/db/schema";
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
