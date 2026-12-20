import { and, eq, inArray, isNull } from "drizzle-orm";
import {
  integrationEvents,
  invoiceLines,
  invoices,
  poLines,
  receiptLines,
  suppliers,
  users,
} from "@/lib/db/schema";
import { type MatchException } from "@/domain/matching";
import { type PaymentTerms } from "@/domain/dates";
import { countEligibleApprovers } from "./eligible-approvers";
import { audit, DomainError, invoiceTaxMinor, invoiceTotalMinor, loadNetLines, pgErrorCode, type Tx } from "./shared";

export interface CreateInvoiceInput {
  /** Omit for an invoice. A credit note takes currency and purchase order from the invoice it credits. */
  kind?: "INVOICE" | "CREDIT_NOTE";
  /** On a credit note only, and required there. */
  creditedInvoiceId?: string | null;
  supplierId: string;
  /** Omit for an invoice without a purchase order. */
  purchaseOrderId?: string | null;
  /** Without a purchase order only; with one the order's currency applies. */
  currency?: string | null;
  number: string;
  /** Tax total as printed on the supplier invoice, in minor units. */
  statedTaxMinor?: number | null;
  /** ISO dates and days; the due date defaults to issue date plus terms. */
  issueDate?: string | null;
  dueDate?: string | null;
  paymentTermsDays?: number | null;
  /** taxRateBps: basis points, 0 to 10000; null or omitted means unknown, which is not 0. */
  lines: {
    poLineId?: string;
    description?: string;
    /** Without a purchase order only. */
    costCenterId?: string;
    quantity?: number;
    unitPriceMinor?: number;
    amountMinor?: number;
    taxRateBps?: number | null;
    /** One of the ten codes of the invoice line column, or null: kept from an imported file, never entered. */
    taxCategory?: string | null;
  }[];
}

export type InvoiceInputLine = CreateInvoiceInput["lines"][number];

export type PoLineRow = typeof poLines.$inferSelect;

export interface InvoiceHeader {
  supplierId: string;
  purchaseOrderId: string | null;
  currency: string;
  number: string;
  status: "PENDING" | "MATCHED";
  statedTaxMinor: number | null;
  kind?: "CREDIT_NOTE";
  creditedInvoiceId?: string;
}

export async function insertInvoiceWithLines(
  tx: Tx,
  header: InvoiceHeader,
  lines: InvoiceInputLine[],
  terms: PaymentTerms,
  actorUserId: string,
  auditPayload: Record<string, unknown> = {},
) {
  try {
    const [invoice] = await tx
      .insert(invoices)
      .values({ ...header, ...terms, createdByUserId: actorUserId })
      .returning();
    await tx.insert(invoiceLines).values(
      lines.map((l) => ({
        invoiceId: invoice.id,
        poLineId: l.poLineId ?? null,
        description: l.description?.trim() ?? null,
        costCenterId: l.costCenterId ?? null,
        quantity: l.quantity!,
        unitPriceMinor: l.unitPriceMinor!,
        amountMinor: l.amountMinor ?? null,
        taxRateBps: l.taxRateBps ?? null,
        taxCategory: l.taxCategory ?? null,
      })),
    );
    await audit(tx, "invoice", invoice.id, "CREATED", actorUserId, { number: header.number, ...auditPayload });
    return invoice;
  } catch (error) {
    if (pgErrorCode(error) === "23505") {
      throw new DomainError("INVALID_STATE", "Invoice number already exists for this supplier");
    }
    throw error;
  }
}

// PENDING and EXCEPTION invoices are not yet committed spend.
export const COMMITTED_INVOICE_STATUSES: ("MATCHED" | "APPROVED")[] = ["MATCHED", "APPROVED"];

export type BilledLine = Awaited<ReturnType<typeof loadNetLines>>[number];

export type QtyByPoLine = Record<string, number>;

/** The TypeScript side of CREDIT_SIGN, for rows that are already committed. */
export function signed({ kind, status }: Pick<Invoice, "kind" | "status">, value: number) {
  if (status === "REJECTED" || status === "VOIDED") return 0;
  if (kind !== "CREDIT_NOTE") return value;
  return status === "APPROVED" ? -value : 0;
}

export async function loadPriorInvoicedQty(
  tx: Tx,
  invoice: { id: string; purchaseOrderId: string },
  poLineRows: PoLineRow[],
): Promise<QtyByPoLine> {
  const byPoLine: QtyByPoLine = {};
  if (poLineRows.length === 0) return byPoLine;
  const rows = await tx
    .select({ poLineId: invoiceLines.poLineId, qty: invoiceLines.quantity, invoiceId: invoiceLines.invoiceId, kind: invoices.kind, status: invoices.status })
    .from(invoiceLines)
    .innerJoin(invoices, eq(invoiceLines.invoiceId, invoices.id))
    .where(
      and(
        inArray(invoiceLines.poLineId, poLineRows.map((p) => p.id)),
        eq(invoices.purchaseOrderId, invoice.purchaseOrderId),
        inArray(invoices.status, COMMITTED_INVOICE_STATUSES),
      ),
    );
  for (const l of rows) {
    if (l.poLineId && l.invoiceId !== invoice.id) {
      byPoLine[l.poLineId] = (byPoLine[l.poLineId] ?? 0) + signed(l, l.qty);
    }
  }
  return byPoLine;
}

export async function loadPriorInvoicedAmount(
  tx: Tx,
  invoice: { id: string; purchaseOrderId: string },
  poLineRows: PoLineRow[],
): Promise<QtyByPoLine> {
  const byPoLine: QtyByPoLine = {};
  const serviceIds = poLineRows.filter((p) => p.kind === "SERVICE").map((p) => p.id);
  if (serviceIds.length === 0) return byPoLine;
  const rows = await tx
    .select({
      poLineId: invoiceLines.poLineId,
      invoiceId: invoiceLines.invoiceId,
      amountMinor: invoiceLines.amountMinor,
      qty: invoiceLines.quantity,
      unit: invoiceLines.unitPriceMinor,
      kind: invoices.kind,
      status: invoices.status,
    })
    .from(invoiceLines)
    .innerJoin(invoices, eq(invoiceLines.invoiceId, invoices.id))
    .where(
      and(
        inArray(invoiceLines.poLineId, serviceIds),
        eq(invoices.purchaseOrderId, invoice.purchaseOrderId),
        inArray(invoices.status, COMMITTED_INVOICE_STATUSES),
      ),
    );
  for (const row of rows) {
    if (!row.poLineId || row.invoiceId === invoice.id) continue;
    byPoLine[row.poLineId] = (byPoLine[row.poLineId] ?? 0) + signed(row, row.amountMinor ?? row.qty * row.unit);
  }
  return byPoLine;
}

export async function loadPriorInvoicedByPoLine(
  tx: Tx,
  invoice: { id: string; purchaseOrderId: string },
  poLineRows: PoLineRow[],
) {
  const qtyByPoLine = await loadPriorInvoicedQty(tx, invoice, poLineRows);
  const amountByPoLine = await loadPriorInvoicedAmount(tx, invoice, poLineRows);
  return { qtyByPoLine, amountByPoLine };
}

export async function notifyInvoiceException(
  tx: Tx,
  invoice: { id: string; number: string },
  exceptions: MatchException[],
) {
  const financeUsers = await tx.select({ email: users.email }).from(users).where(and(eq(users.role, "FINANCE"), isNull(users.deactivatedAt)));
  if (financeUsers.length === 0) return;
  await tx.insert(integrationEvents).values({
    eventType: "INVOICE_EXCEPTION",
    payload: {
      to: financeUsers.map((f) => f.email),
      invoiceId: invoice.id,
      invoiceNumber: invoice.number,
      exceptions,
    },
  });
}

/** Why a document in this status cannot be matched, or null while it can. APPROVED, REJECTED and VOIDED are final. */
export function matchRefusal(status: Invoice["status"]): string | null {
  if (status === "APPROVED") return "Approved invoice cannot be re-matched";
  if (status === "REJECTED" || status === "VOIDED") return "A rejected or voided invoice cannot be re-matched";
  return null;
}

/** Conditional on the status: an approve that committed while this match waited for a lock stays. */
export async function writeMatchResult(tx: Tx, invoiceId: string, status: "MATCHED" | "EXCEPTION", exceptions: MatchException[]) {
  const written = await tx
    .update(invoices)
    .set({ status, exceptions })
    .where(and(eq(invoices.id, invoiceId), inArray(invoices.status, ["PENDING", "MATCHED", "EXCEPTION"])))
    .returning({ id: invoices.id });
  if (written.length === 0) {
    const [row] = await tx.select({ status: invoices.status }).from(invoices).where(eq(invoices.id, invoiceId));
    throw new DomainError("INVALID_STATE", (row && matchRefusal(row.status)) ?? "Invoice cannot be re-matched");
  }
}

export async function recordMatch(
  tx: Tx,
  invoice: { id: string; number: string },
  exceptions: MatchException[],
  actorUserId: string,
) {
  const status = exceptions.length === 0 ? ("MATCHED" as const) : ("EXCEPTION" as const);
  await writeMatchResult(tx, invoice.id, status, exceptions);
  await audit(tx, "invoice", invoice.id, status, actorUserId, { exceptions });
  if (status === "EXCEPTION") await notifyInvoiceException(tx, invoice, exceptions);
  return { status, exceptions };
}

export type Invoice = typeof invoices.$inferSelect;

/** The one place an invoice with an order and a credit note become APPROVED; the caller holds the row lock.
 *  The person who entered the document cannot approve it, an ADMIN included. An unknown creator skips the rule. */
export async function claimMatched(tx: Tx, invoiceId: string, actorUserId: string) {
  const [row] = await tx
    .select({ createdByUserId: invoices.createdByUserId, kind: invoices.kind, status: invoices.status })
    .from(invoices)
    .where(eq(invoices.id, invoiceId));
  if (row?.status === "MATCHED" && row.createdByUserId && row.createdByUserId === actorUserId) {
    const none = (await countEligibleApprovers(tx, "FINANCE", [actorUserId])) === 0;
    throw new DomainError(
      "FORBIDDEN",
      `The person who entered ${row.kind === "CREDIT_NOTE" ? "a credit note" : "an invoice"} cannot approve it` +
        (none ? ". No other active user holds the role FINANCE or ADMIN: add one to approve this invoice" : ""),
    );
  }
  // Conditional update is the lock: a concurrent approver matches zero rows.
  const claimed = await tx
    .update(invoices)
    .set({ status: "APPROVED", approvedByUserId: actorUserId })
    .where(and(eq(invoices.id, invoiceId), eq(invoices.status, "MATCHED")))
    .returning({ id: invoices.id });
  if (claimed.length === 0) {
    throw new DomainError("INVALID_STATE", "Only MATCHED invoices can be approved");
  }
  await audit(tx, "invoice", invoiceId, "APPROVED", actorUserId, row && row.createdByUserId === null ? { enteredByUnknown: true } : undefined);
}

/** The supplier and money fields both approval events carry. Amounts are positive on both kinds. */
export async function approvedTotals(tx: Tx, invoice: Invoice) {
  const [invSupplier] = await tx.select().from(suppliers).where(eq(suppliers.id, invoice.supplierId));
  const totalMinor = await invoiceTotalMinor(tx, invoice.id);
  const taxMinor = await invoiceTaxMinor(tx, invoice.id, invoice.currency);
  return {
    supplier: invSupplier?.name ?? "",
    supplierId: invoice.supplierId,
    currency: invoice.currency,
    totalMinor,
    taxMinor,
    grossMinor: taxMinor === null ? null : totalMinor + taxMinor,
    purchaseOrderId: invoice.purchaseOrderId,
  };
}

export async function loadReceivedQtyByPoLine(tx: Tx, poLineRows: PoLineRow[]): Promise<QtyByPoLine> {
  const received: QtyByPoLine = {};
  if (poLineRows.length === 0) return received;
  const recs = await tx
    .select({ poLineId: receiptLines.poLineId, qty: receiptLines.quantityReceived })
    .from(receiptLines)
    .where(inArray(receiptLines.poLineId, poLineRows.map((p) => p.id)));
  for (const r of recs) {
    received[r.poLineId] = (received[r.poLineId] ?? 0) + r.qty;
  }
  return received;
}

// addReceipt records service acceptance as a receipt line, so any receipt accepts the whole line.
export async function loadAcceptedServiceByPoLine(tx: Tx, poLineRows: PoLineRow[]): Promise<QtyByPoLine> {
  const services = poLineRows.filter((p) => p.kind === "SERVICE");
  if (services.length === 0) return {};
  const accepted = await tx
    .select({ poLineId: receiptLines.poLineId })
    .from(receiptLines)
    .where(inArray(receiptLines.poLineId, services.map((p) => p.id)));
  const acceptedIds = new Set(accepted.map((r) => r.poLineId));
  return Object.fromEntries(
    services
      .filter((p) => acceptedIds.has(p.id))
      .map((p) => [p.id, p.quantityOrdered * p.unitPriceMinor]),
  );
}
