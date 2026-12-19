import { and, eq, inArray, ne, sql } from "drizzle-orm";
import { integrationEvents, invoiceLines, invoices } from "@/lib/db/schema";
import { billedPerPoLine, checkCreditNote, type CreditNoteContext } from "@/domain/credit-note";
import { MAX_MINOR_AMOUNT } from "@/domain/money";
import { type PaymentTerms } from "@/domain/dates";
import { DomainError, loadConsumed, loadNetLines, returnBudget, type Tx } from "./shared";
import {
  approvedTotals,
  claimMatched,
  COMMITTED_INVOICE_STATUSES,
  insertInvoiceWithLines,
  matchRefusal,
  recordMatch,
  type BilledLine,
  type CreateInvoiceInput,
  type Invoice,
  type InvoiceInputLine,
} from "./invoice-core";

/** A credit note line must point at something the credited invoice billed. A goods line also keeps the
 *  billed unit price: quantity comes off the order, so it must never come off without its amount. */
export function assertCreditLines(lines: InvoiceInputLine[], billed: BilledLine[], hasOrder: boolean) {
  const poLineIds = new Set(billed.map((l) => l.poLineId));
  const costCenterIds = new Set(billed.map((l) => l.costCenterId));
  let netMinor = 0;
  for (const [i, line] of lines.entries()) {
    const refuse = (message: string) => {
      throw new DomainError("VALIDATION", `line ${i}: ${message}`);
    };
    if (hasOrder) {
      if (!line.poLineId || !poLineIds.has(line.poLineId)) refuse("poLineId must be a line the credited invoice bills");
      if (line.costCenterId != null) refuse("costCenterId is only allowed when the credited invoice has no order");
      const sameLine = billed.filter((b) => b.poLineId === line.poLineId);
      if (sameLine[0].poKind === "GOODS" && !sameLine.some((b) => b.unitPriceMinor === line.unitPriceMinor)) {
        refuse("a goods line must be credited at the unit price the invoice billed");
      }
      if (sameLine[0].poKind === "SERVICE" && line.quantity !== 1) refuse("a service line is credited with quantity 1");
    } else {
      if (line.poLineId != null || line.amountMinor != null) refuse("poLineId and amountMinor need a purchase order");
      if (!line.description) refuse("description is required");
      if (typeof line.costCenterId !== "string" || !costCenterIds.has(line.costCenterId.toLowerCase())) {
        refuse("costCenterId must be one the credited invoice used");
      }
    }
    netMinor += line.quantity! * line.unitPriceMinor!;
  }
  if (netMinor > MAX_MINOR_AMOUNT) {
    throw new DomainError("VALIDATION", `the invoice total must be at most ${MAX_MINOR_AMOUNT} minor units`);
  }
}

/** APPROVED is final and the caps are checked at matching. The key share is only for lock order: without
 *  it the insert locks the order before the credited invoice, and a sibling's match can deadlock with it. */
export async function createCreditNote(
  tx: Tx,
  input: CreateInvoiceInput,
  number: string,
  terms: PaymentTerms,
  actorUserId: string,
) {
  const [credited] = await tx.select().from(invoices).where(eq(invoices.id, input.creditedInvoiceId!)).for("key share");
  if (!credited) throw new DomainError("NOT_FOUND", "Credited invoice not found");
  if (credited.kind !== "INVOICE") throw new DomainError("VALIDATION", "A credit note cannot credit a credit note");
  if (credited.status !== "APPROVED") {
    throw new DomainError("INVALID_STATE", "Only an APPROVED invoice can be credited");
  }
  if (credited.supplierId !== input.supplierId) {
    throw new DomainError("VALIDATION", "supplierId does not match the credited invoice supplier");
  }
  const billed = await loadNetLines(tx, eq(invoiceLines.invoiceId, credited.id));
  assertCreditLines(input.lines, billed, credited.purchaseOrderId !== null);
  return insertInvoiceWithLines(
    tx,
    {
      kind: "CREDIT_NOTE",
      creditedInvoiceId: credited.id,
      supplierId: credited.supplierId,
      purchaseOrderId: credited.purchaseOrderId,
      currency: credited.currency,
      number,
      status: "PENDING",
      statedTaxMinor: input.statedTaxMinor ?? null,
    },
    input.lines,
    terms,
    actorUserId,
    { creditedInvoice: credited.number },
  );
}

/** What the credited invoice billed and what its other committed credit notes already took. */
export async function loadCreditContext(tx: Tx, creditNoteId: string, credited: Invoice): Promise<CreditNoteContext> {
  const billed = await loadNetLines(tx, eq(invoiceLines.invoiceId, credited.id));
  const reservations = await loadConsumed(tx, credited.id);
  const creditedBefore = await loadNetLines(
    tx,
    and(
      eq(invoices.creditedInvoiceId, credited.id),
      inArray(invoices.status, COMMITTED_INVOICE_STATUSES),
      ne(invoices.id, creditNoteId),
    ),
  );
  return {
    invoiceNetMinor: billed.reduce((sum, l) => sum + l.netMinor, 0),
    hasOrder: credited.purchaseOrderId !== null,
    billedByPoLine: billedPerPoLine(billed),
    consumedByCostCenter: Object.fromEntries(reservations.map((r) => [r.costCenterId, r.amountMinor])),
    creditedBefore,
  };
}

/** Lock order: credit note, credited invoice, purchase order. Two notes of one invoice take turns. */
export async function matchCreditNote(tx: Tx, creditNoteId: string, actorUserId: string) {
  const [note] = await tx.select().from(invoices).where(eq(invoices.id, creditNoteId)).for("update");
  const refusal = matchRefusal(note.status);
  if (refusal) throw new DomainError("INVALID_STATE", refusal);
  const [credited] = await tx.select().from(invoices).where(eq(invoices.id, note.creditedInvoiceId!)).for("update");
  if (note.purchaseOrderId) {
    await tx.execute(sql`SELECT id FROM purchase_orders WHERE id = ${note.purchaseOrderId} FOR UPDATE`);
  }
  const context = await loadCreditContext(tx, note.id, credited);
  const exceptions = checkCreditNote(context, await loadNetLines(tx, eq(invoiceLines.invoiceId, note.id)));
  return recordMatch(tx, note, exceptions, actorUserId);
}

/** One FINANCE or ADMIN approval. Budget comes back only if the credited invoice itself consumed it. */
export async function approveCreditNote(tx: Tx, note: Invoice, actorUserId: string) {
  const [credited] = await tx.select().from(invoices).where(eq(invoices.id, note.creditedInvoiceId!)).for("update");
  if (credited.paymentStatus === "SCHEDULED") {
    throw new DomainError("INVALID_STATE", "The credited invoice is in a payment file; cancel the file or record the payment first");
  }
  await claimMatched(tx, note.id, actorUserId);
  if (!credited.purchaseOrderId) await returnBudget(tx, note, credited.id);
  await tx.insert(integrationEvents).values({
    eventType: "CREDIT_NOTE_APPROVED",
    payload: {
      creditNoteId: note.id,
      creditNoteNumber: note.number,
      creditedInvoiceId: credited.id,
      creditedInvoiceNumber: credited.number,
      ...(await approvedTotals(tx, note)),
    },
  });
  return { status: "APPROVED" as const };
}
