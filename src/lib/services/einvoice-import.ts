import { and, eq, isNull, ne, sql } from "drizzle-orm";
import { EInvoiceRefusal, type EInvoiceDraft } from "@/domain/einvoice";
import type { EInvoicePdfRefusal } from "@/domain/einvoice-pdf";
import { db } from "@/lib/db";
import { invoices, purchaseOrders, suppliers } from "@/lib/db/schema";
import { t } from "@/lib/i18n";
import { isUuid } from "@/lib/ids";

export interface EInvoiceLinkWarning {
  code:
    | "SUPPLIER_NAME_DIFFERS"
    | "CREDITED_INVOICE_NOT_FOUND"
    | "CREDITED_INVOICE_NOT_APPROVED"
    | "CREDITED_INVOICE_IS_CREDIT_NOTE";
}

export interface EInvoiceProposals {
  supplierId: string | null;
  purchaseOrderId: string | null;
  creditedInvoiceId: string | null;
  warnings: EInvoiceLinkWarning[];
}

export const einvoiceRefusalText = (refusal: EInvoiceRefusal | EInvoicePdfRefusal) => t(`invoices.einvoice_refusal_${refusal.rule}`);

const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

async function referencedOrder(reference: string | null) {
  if (!reference || !isUuid(reference)) return null;
  const [order] = await db
    .select({ id: purchaseOrders.id, currency: purchaseOrders.currency, supplierId: suppliers.id, supplier: suppliers.name })
    .from(purchaseOrders)
    .innerJoin(suppliers, eq(suppliers.id, purchaseOrders.supplierId))
    .where(and(eq(purchaseOrders.id, reference), ne(purchaseOrders.status, "CANCELLED")));
  return order ?? null;
}

async function supplierByName(name: string | null): Promise<string | null> {
  if (!name) return null;
  const [supplier] = await db
    .select({ id: suppliers.id })
    .from(suppliers)
    .where(and(sql`lower(${suppliers.name}) = lower(${name.trim()})`, isNull(suppliers.archivedAt)));
  return supplier?.id ?? null;
}

async function creditedInvoice(draft: EInvoiceDraft, supplierId: string | null) {
  const number = draft.creditedInvoiceNumber;
  const [found] =
    supplierId && number
      ? await db
          .select({ id: invoices.id, kind: invoices.kind, status: invoices.status, currency: invoices.currency })
          .from(invoices)
          .where(and(eq(invoices.supplierId, supplierId), eq(invoices.number, number), isNull(invoices.closedAt)))
      : [];
  const none = (code: EInvoiceLinkWarning["code"]) => ({ id: null, warnings: [{ code }] });
  if (!found) return none("CREDITED_INVOICE_NOT_FOUND");
  if (found.currency !== draft.currency) throw new EInvoiceRefusal("CURRENCY_MISMATCH_CREDITED_INVOICE");
  if (found.kind !== "INVOICE") return none("CREDITED_INVOICE_IS_CREDIT_NOTE");
  if (found.status !== "APPROVED") return none("CREDITED_INVOICE_NOT_APPROVED");
  return { id: found.id, warnings: [] };
}

/** Reads only: a link is an exact id, an exact lower-case name or an exact number, or it is null. */
export async function proposeEInvoiceLinks(draft: EInvoiceDraft): Promise<EInvoiceProposals> {
  const order = draft.kind === "INVOICE" ? await referencedOrder(draft.orderReference) : null;
  if (order) {
    if (order.currency !== draft.currency) throw new EInvoiceRefusal("CURRENCY_MISMATCH_ORDER");
    const differs = draft.supplierName !== null && !sameName(draft.supplierName, order.supplier);
    return {
      supplierId: order.supplierId,
      purchaseOrderId: order.id,
      creditedInvoiceId: null,
      warnings: differs ? [{ code: "SUPPLIER_NAME_DIFFERS" }] : [],
    };
  }
  const supplierId = await supplierByName(draft.supplierName);
  const credited = draft.kind === "CREDIT_NOTE" ? await creditedInvoice(draft, supplierId) : { id: null, warnings: [] };
  return { supplierId, purchaseOrderId: null, creditedInvoiceId: credited.id, warnings: credited.warnings };
}
