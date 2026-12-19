import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { invoiceLines, invoices, poLines, suppliers } from "@/lib/db/schema";
import { billingNetMinor } from "@/domain/invoice-tax";
import { ageOpenItems, openAmount, type CurrencyAging, type OpenItem, type PayableDoc } from "@/domain/payables";
import { todayIso } from "@/lib/timezone";
import type { DbOrTx } from "@/lib/services/p2p/shared";

export const MAX_OPEN_INVOICES = 5_000;

export interface OpenInvoice extends OpenItem {
  id: string;
  number: string;
  paymentStatus: string;
}

export interface OpenInvoices {
  items: OpenInvoice[];
  truncated: boolean;
}

/** Invoices still to pay: kind INVOICE, APPROVED, not PAID (written as <> so a later status counts as open). `anyState` drops both state filters: the open amount of one invoice in any state. */
export async function loadOpenInvoices(dbOrTx: DbOrTx, filter: { invoiceIds?: string[]; limit?: number; anyState?: boolean } = {}): Promise<OpenInvoices> {
  const cap = filter.limit ?? MAX_OPEN_INVOICES;
  if (filter.invoiceIds && filter.invoiceIds.length === 0) return { items: [], truncated: false };
  const rows = await dbOrTx
    .select({
      id: invoices.id,
      number: invoices.number,
      supplierId: invoices.supplierId,
      supplierName: suppliers.name,
      currency: invoices.currency,
      dueDate: invoices.dueDate,
      paymentStatus: invoices.paymentStatus,
      statedTaxMinor: invoices.statedTaxMinor,
    })
    .from(invoices)
    .innerJoin(suppliers, eq(suppliers.id, invoices.supplierId))
    .where(
      and(
        eq(invoices.kind, "INVOICE"),
        filter.anyState ? undefined : eq(invoices.status, "APPROVED"),
        filter.anyState ? undefined : sql`${invoices.paymentStatus} <> 'PAID'`,
        filter.invoiceIds ? inArray(invoices.id, filter.invoiceIds) : undefined,
      ),
    )
    .orderBy(sql`${invoices.dueDate} ASC NULLS LAST`, asc(invoices.id))
    .limit(cap + 1);
  const truncated = rows.length > cap;
  const page = truncated ? rows.slice(0, cap) : rows;
  if (page.length === 0) return { items: [], truncated };

  const credits = await dbOrTx
    .select({ id: invoices.id, creditedInvoiceId: invoices.creditedInvoiceId, statedTaxMinor: invoices.statedTaxMinor, currency: invoices.currency })
    .from(invoices)
    .where(and(eq(invoices.status, "APPROVED"), eq(invoices.kind, "CREDIT_NOTE"), inArray(invoices.creditedInvoiceId, page.map((r) => r.id))));
  const docIds = [...page.map((r) => r.id), ...credits.map((c) => c.id)];
  const lineRows = await dbOrTx
    .select({
      invoiceId: invoiceLines.invoiceId,
      kind: poLines.kind,
      quantity: invoiceLines.quantity,
      unitPriceMinor: invoiceLines.unitPriceMinor,
      amountMinor: invoiceLines.amountMinor,
      taxRateBps: invoiceLines.taxRateBps,
    })
    .from(invoiceLines)
    .leftJoin(poLines, eq(poLines.id, invoiceLines.poLineId))
    .where(inArray(invoiceLines.invoiceId, docIds));
  const linesOf = new Map<string, PayableDoc["lines"]>();
  for (const l of lineRows) {
    const list = linesOf.get(l.invoiceId) ?? [];
    list.push({
      quantity: l.quantity,
      unitPriceMinor: l.unitPriceMinor,
      amountMinor: billingNetMinor({ kind: l.kind, quantity: l.quantity, unitPriceMinor: l.unitPriceMinor, amountMinor: l.amountMinor }),
      taxRateBps: l.taxRateBps,
    });
    linesOf.set(l.invoiceId, list);
  }
  const creditsOf = new Map<string, PayableDoc[]>();
  for (const c of credits) {
    const list = creditsOf.get(c.creditedInvoiceId as string) ?? [];
    list.push({ lines: linesOf.get(c.id) ?? [], currency: c.currency, statedTaxMinor: c.statedTaxMinor });
    creditsOf.set(c.creditedInvoiceId as string, list);
  }
  const items = page.map((r) => ({
    id: r.id,
    number: r.number,
    supplierId: r.supplierId,
    supplierName: r.supplierName,
    currency: r.currency,
    dueDate: r.dueDate,
    paymentStatus: r.paymentStatus,
    ...openAmount({ lines: linesOf.get(r.id) ?? [], currency: r.currency, statedTaxMinor: r.statedTaxMinor }, creditsOf.get(r.id) ?? []),
  }));
  return { items, truncated };
}

export interface AgingReport {
  asOf: string;
  truncated: boolean;
  currencies: CurrencyAging[];
}

/** Open amounts by days past due, per supplier and currency: the state of today. Read-only. */
export async function agingReport(today: string = todayIso()): Promise<AgingReport> {
  const { items, truncated } = await loadOpenInvoices(db);
  return { asOf: today, truncated, currencies: ageOpenItems(items.filter((i) => i.openMinor > 0), today) };
}
