import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import {
  integrationEvents,
  invoiceLines,
  invoices,
  poLines,
  purchaseOrders,
  receiptLines,
  suppliers,
  users,
} from "@/lib/db/schema";
import { matchInvoice, type MatchException } from "@/domain/matching";
import { invoiceTaxSummary } from "@/domain/invoice-tax";
import { MAX_MINOR_AMOUNT } from "@/domain/money";
import { resolvePaymentTerms, type PaymentTerms } from "@/domain/dates";
import { currentTokenAttribution } from "@/lib/services/actor-context";
import { assertFinanceOrAdmin } from "./invoice-payment";
import { audit, DomainError, pgErrorCode, type Tx } from "./shared";

export interface CreateInvoiceInput {
  supplierId: string;
  purchaseOrderId: string;
  number: string;
  /** Tax total as printed on the supplier invoice, in minor units. */
  statedTaxMinor?: number | null;
  /** ISO dates and days; the due date defaults to issue date plus terms. */
  issueDate?: string | null;
  dueDate?: string | null;
  paymentTermsDays?: number | null;
  /** taxRateBps: basis points, 0 to 10000; null or omitted means unknown, which is not 0. */
  lines: { poLineId?: string; quantity?: number; unitPriceMinor?: number; amountMinor?: number; taxRateBps?: number | null }[];
}

type InvoiceInputLine = CreateInvoiceInput["lines"][number];
type PoLineRow = typeof poLines.$inferSelect;

function validateInvoiceLine(line: InvoiceInputLine, i: number) {
  if (typeof line.quantity !== "number" || !Number.isInteger(line.quantity) || line.quantity <= 0) {
    throw new DomainError("VALIDATION", `line ${i}: quantity must be a positive integer`);
  }
  if (
    typeof line.unitPriceMinor !== "number" ||
    !Number.isInteger(line.unitPriceMinor) ||
    line.unitPriceMinor < 0
  ) {
    throw new DomainError("VALIDATION", `line ${i}: unitPriceMinor must be a non-negative integer`);
  }
  if (!Number.isSafeInteger(line.quantity * line.unitPriceMinor)) {
    throw new DomainError("VALIDATION", `line ${i}: quantity times unitPriceMinor is too large`);
  }
  if (line.amountMinor !== undefined && (!Number.isInteger(line.amountMinor) || line.amountMinor < 0)) {
    throw new DomainError("VALIDATION", `line ${i}: amountMinor must be a non-negative integer`);
  }
  const rate = line.taxRateBps;
  if (rate !== undefined && rate !== null && (!Number.isInteger(rate) || rate < 0 || rate > 10_000)) {
    throw new DomainError("VALIDATION", `line ${i}: taxRateBps must be an integer from 0 to 10000`);
  }
}

function validateInvoiceTax(input: CreateInvoiceInput) {
  const stated = input.statedTaxMinor;
  if (stated !== undefined && stated !== null && (!Number.isInteger(stated) || stated < 0 || stated > MAX_MINOR_AMOUNT)) {
    throw new DomainError("VALIDATION", "statedTaxMinor must be a non-negative integer within the integer limit");
  }
  try {
    invoiceTaxSummary(
      input.lines.map((l) => ({ ...l, quantity: l.quantity!, unitPriceMinor: l.unitPriceMinor! })),
      "EUR",
      stated,
    );
  } catch {
    throw new DomainError("VALIDATION", "an invoice line amount is too large for a tax calculation");
  }
}

function validateInvoiceInput(input: CreateInvoiceInput): string {
  if (!input.supplierId) throw new DomainError("VALIDATION", "supplierId is required");
  if (!input.purchaseOrderId) throw new DomainError("VALIDATION", "purchaseOrderId is required");
  const number = input.number?.trim();
  if (!number) throw new DomainError("VALIDATION", "number is required");
  if (!Array.isArray(input.lines) || input.lines.length === 0) {
    throw new DomainError("VALIDATION", "at least one invoice line is required");
  }
  input.lines.forEach((line, i) => validateInvoiceLine(line, i));
  validateInvoiceTax(input);
  return number;
}

async function assertInvoiceLinesBelongToPo(tx: Tx, purchaseOrderId: string, lines: InvoiceInputLine[]) {
  const referencedPoLineIds = lines
    .map((l) => l.poLineId)
    .filter((id): id is string => typeof id === "string");
  const poLineRows = referencedPoLineIds.length
    ? await tx
        .select()
        .from(poLines)
        .where(and(inArray(poLines.id, referencedPoLineIds), eq(poLines.purchaseOrderId, purchaseOrderId)))
    : [];
  const poLineIds = new Set(poLineRows.map((p) => p.id));
  for (const [i, line] of lines.entries()) {
    if (line.poLineId && !poLineIds.has(line.poLineId)) {
      throw new DomainError("VALIDATION", `line ${i}: poLineId does not belong to this PO`);
    }
  }
}

async function insertInvoiceWithLines(
  tx: Tx,
  po: { id: string; supplierId: string; currency: string },
  number: string,
  lines: InvoiceInputLine[],
  statedTaxMinor: number | null,
  terms: PaymentTerms,
  actorUserId: string,
) {
  try {
    const [invoice] = await tx
      .insert(invoices)
      .values({
        supplierId: po.supplierId,
        purchaseOrderId: po.id,
        currency: po.currency,
        number,
        status: "PENDING",
        statedTaxMinor,
        ...terms,
      })
      .returning();
    await tx.insert(invoiceLines).values(
      lines.map((l) => ({
        invoiceId: invoice.id,
        poLineId: l.poLineId ?? null,
        quantity: l.quantity!,
        unitPriceMinor: l.unitPriceMinor!,
        amountMinor: l.amountMinor ?? null,
        taxRateBps: l.taxRateBps ?? null,
      })),
    );
    await audit(tx, "invoice", invoice.id, "CREATED", actorUserId, { number });
    return invoice;
  } catch (error) {
    if (pgErrorCode(error) === "23505") {
      throw new DomainError("INVALID_STATE", "Invoice number already exists for this supplier");
    }
    throw error;
  }
}

export async function createInvoice(input: CreateInvoiceInput, actorUserId: string) {
  const number = validateInvoiceInput(input);
  const terms = resolvePaymentTerms(
    { issueDate: null, dueDate: null, paymentTermsDays: null },
    { issueDate: input.issueDate, dueDate: input.dueDate, paymentTermsDays: input.paymentTermsDays },
  );
  if (!terms.ok) throw new DomainError("VALIDATION", terms.message);

  const setsTerms = input.issueDate != null || input.dueDate != null || input.paymentTermsDays != null;
  if (setsTerms && currentTokenAttribution()) {
    throw new DomainError("FORBIDDEN", "Payment terms can only be set in a FINANCE or ADMIN session");
  }

  return db.transaction(async (tx) => {
    if (setsTerms) await assertFinanceOrAdmin(tx, actorUserId);
    const [po] = await tx.select().from(purchaseOrders).where(eq(purchaseOrders.id, input.purchaseOrderId));
    if (!po) throw new DomainError("NOT_FOUND", "PO not found");
    if (po.supplierId !== input.supplierId) {
      throw new DomainError("VALIDATION", "supplierId does not match the PO supplier");
    }
    await assertInvoiceLinesBelongToPo(tx, po.id, input.lines);
    return insertInvoiceWithLines(tx, po, number, input.lines, input.statedTaxMinor ?? null, terms.terms, actorUserId);
  });
}

// PENDING and EXCEPTION invoices are not yet committed spend.
export const COMMITTED_INVOICE_STATUSES: ("MATCHED" | "APPROVED")[] = ["MATCHED", "APPROVED"];

type QtyByPoLine = Record<string, number>;

async function loadPoLinesForInvoice(
  tx: Tx,
  invLines: { poLineId: string | null }[],
  purchaseOrderId: string,
): Promise<PoLineRow[]> {
  const referencedPoLineIds = invLines.map((l) => l.poLineId).filter((v): v is string => v !== null);
  if (referencedPoLineIds.length === 0) return [];
  return tx
    .select()
    .from(poLines)
    .where(and(inArray(poLines.id, referencedPoLineIds), eq(poLines.purchaseOrderId, purchaseOrderId)));
}

async function loadReceivedQtyByPoLine(tx: Tx, poLineRows: PoLineRow[]): Promise<QtyByPoLine> {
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
async function loadAcceptedServiceByPoLine(tx: Tx, poLineRows: PoLineRow[]): Promise<QtyByPoLine> {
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

async function loadPriorInvoicedQty(
  tx: Tx,
  invoice: { id: string; purchaseOrderId: string },
  poLineRows: PoLineRow[],
): Promise<QtyByPoLine> {
  const byPoLine: QtyByPoLine = {};
  if (poLineRows.length === 0) return byPoLine;
  const rows = await tx
    .select({ poLineId: invoiceLines.poLineId, qty: invoiceLines.quantity, invoiceId: invoiceLines.invoiceId })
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
      byPoLine[l.poLineId] = (byPoLine[l.poLineId] ?? 0) + l.qty;
    }
  }
  return byPoLine;
}

async function loadPriorInvoicedAmount(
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
    byPoLine[row.poLineId] = (byPoLine[row.poLineId] ?? 0) + (row.amountMinor ?? row.qty * row.unit);
  }
  return byPoLine;
}

async function loadPriorInvoicedByPoLine(
  tx: Tx,
  invoice: { id: string; purchaseOrderId: string },
  poLineRows: PoLineRow[],
) {
  const qtyByPoLine = await loadPriorInvoicedQty(tx, invoice, poLineRows);
  const amountByPoLine = await loadPriorInvoicedAmount(tx, invoice, poLineRows);
  return { qtyByPoLine, amountByPoLine };
}

async function notifyInvoiceException(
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

export async function matchInvoiceById(invoiceId: string, actorUserId: string) {
  return db.transaction(async (tx) => {
    const [invoice] = await tx.select().from(invoices).where(eq(invoices.id, invoiceId));
    if (!invoice) throw new DomainError("NOT_FOUND", "Invoice not found");
    if (invoice.status === "APPROVED") {
      throw new DomainError("INVALID_STATE", "Approved invoice cannot be re-matched");
    }

    // PO row lock serializes matches so the prior-invoiced caps see committed sibling invoices.
    await tx.execute(sql`SELECT id FROM purchase_orders WHERE id = ${invoice.purchaseOrderId} FOR UPDATE`);

    const invLines = await tx.select().from(invoiceLines).where(eq(invoiceLines.invoiceId, invoiceId));
    const poLineRows = await loadPoLinesForInvoice(tx, invLines, invoice.purchaseOrderId);
    const receivedQtyByPoLine = await loadReceivedQtyByPoLine(tx, poLineRows);
    const acceptedAmountByPoLine = await loadAcceptedServiceByPoLine(tx, poLineRows);
    const prior = await loadPriorInvoicedByPoLine(tx, invoice, poLineRows);

    const result = matchInvoice(
      {
        poLines: poLineRows.map((p) => ({
          id: p.id,
          quantityOrdered: p.quantityOrdered,
          unitPriceMinor: p.unitPriceMinor,
          kind: p.kind,
        })),
        receivedQtyByPoLine,
        previouslyInvoicedQtyByPoLine: prior.qtyByPoLine,
        previouslyInvoicedAmountByPoLine: prior.amountByPoLine,
        acceptedAmountByPoLine,
      },
      invLines.map((l) => ({
        poLineId: l.poLineId,
        quantity: l.quantity,
        unitPriceMinor: l.unitPriceMinor,
        amountMinor: l.amountMinor ?? undefined,
      })),
    );

    const status = result.status === "MATCHED" ? "MATCHED" : "EXCEPTION";
    await tx.update(invoices).set({ status, exceptions: result.exceptions }).where(eq(invoices.id, invoiceId));
    await audit(tx, "invoice", invoiceId, status, actorUserId, { exceptions: result.exceptions });
    if (status === "EXCEPTION") await notifyInvoiceException(tx, invoice, result.exceptions);
    return { status, exceptions: result.exceptions as MatchException[] };
  });
}

export async function approveInvoice(invoiceId: string, actorUserId: string) {
  return db.transaction(async (tx) => {
    const [actor] = await tx.select().from(users).where(eq(users.id, actorUserId));
    if (!actor || (actor.role !== "FINANCE" && actor.role !== "ADMIN")) {
      throw new DomainError("FORBIDDEN", "Requires FINANCE or ADMIN role");
    }
    const [invoice] = await tx.select().from(invoices).where(eq(invoices.id, invoiceId));
    if (!invoice) throw new DomainError("NOT_FOUND", "Invoice not found");
    // Conditional update is the lock: a concurrent approver matches zero rows.
    const claimed = await tx
      .update(invoices)
      .set({ status: "APPROVED" })
      .where(and(eq(invoices.id, invoiceId), eq(invoices.status, "MATCHED")))
      .returning({ id: invoices.id });
    if (claimed.length === 0) {
      throw new DomainError("INVALID_STATE", "Only MATCHED invoices can be approved");
    }
    await audit(tx, "invoice", invoiceId, "APPROVED", actorUserId);

    const [invSupplier] = await tx.select().from(suppliers).where(eq(suppliers.id, invoice.supplierId));
    const [po] = await tx
      .select({ currency: purchaseOrders.currency })
      .from(purchaseOrders)
      .where(eq(purchaseOrders.id, invoice.purchaseOrderId));
    const totalMinor = await invoiceTotalMinor(tx, invoiceId);
    const taxMinor = await invoiceTaxMinor(tx, invoiceId, po.currency);
    await tx.insert(integrationEvents).values({
      eventType: "INVOICE_APPROVED",
      payload: {
        invoiceId,
        invoiceNumber: invoice.number,
        supplier: invSupplier?.name ?? "",
        supplierId: invoice.supplierId,
        currency: po.currency,
        totalMinor,
        taxMinor,
        grossMinor: taxMinor === null ? null : totalMinor + taxMinor,
        purchaseOrderId: invoice.purchaseOrderId,
      },
    });

    return { status: "APPROVED" as const };
  });
}

/** Tax total on the same net basis as invoiceTotalMinor: null as soon as one line has no rate. */
async function invoiceTaxMinor(tx: Tx, invoiceId: string, currency: string) {
  const rows = await tx
    .select({
      kind: poLines.kind,
      quantity: invoiceLines.quantity,
      unitPriceMinor: invoiceLines.unitPriceMinor,
      amountMinor: invoiceLines.amountMinor,
      taxRateBps: invoiceLines.taxRateBps,
    })
    .from(invoiceLines)
    .leftJoin(poLines, eq(invoiceLines.poLineId, poLines.id))
    .where(eq(invoiceLines.invoiceId, invoiceId));
  const { taxMinor } = invoiceTaxSummary(
    rows.map((r) => ({ ...r, amountMinor: r.kind === "SERVICE" ? r.amountMinor : null })),
    currency,
    null,
  );
  return taxMinor;
}

async function invoiceTotalMinor(tx: Tx, invoiceId: string) {
  // amount_minor is only checked by matching on SERVICE lines, so goods bill at quantity * unit price.
  const [{ total }] = await tx
    .select({
      total: sql<string>`COALESCE(SUM(CASE WHEN ${poLines.kind} = 'SERVICE'
        THEN COALESCE(${invoiceLines.amountMinor}::bigint, ${invoiceLines.quantity}::bigint * ${invoiceLines.unitPriceMinor})
        ELSE ${invoiceLines.quantity}::bigint * ${invoiceLines.unitPriceMinor} END), 0)::bigint`,
    })
    .from(invoiceLines)
    .leftJoin(poLines, eq(invoiceLines.poLineId, poLines.id))
    .where(eq(invoiceLines.invoiceId, invoiceId));
  const totalMinor = Number(total);
  if (!Number.isSafeInteger(totalMinor)) {
    throw new DomainError("INVALID_STATE", `Invoice total ${total} exceeds safe integer range`);
  }
  return totalMinor;
}
