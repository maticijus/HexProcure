import { and, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { budgetReservations, budgets, costCenters, integrationEvents, invoiceLines, invoices, paymentFileItems, paymentFiles, poLines, receiptLines, users } from "@/lib/db/schema";
import { billedPerPoLine, checkCreditNote, type CreditNoteContext } from "@/domain/credit-note";
import { voidCapacityProblems, voidRefusal, type VoidCapacityLine } from "@/domain/credit-note-void";
import { guard as budgetGuard } from "@/domain/budget";
import { MAX_MINOR_AMOUNT, Money } from "@/domain/money";
import { type PaymentTerms } from "@/domain/dates";
import { assertSession, audit, DomainError, loadConsumed, loadNetLines, returnBudget, type Tx } from "./shared";
import {
  approvedTotals,
  claimMatched,
  COMMITTED_INVOICE_STATUSES,
  insertInvoiceWithLines,
  loadPriorInvoicedByPoLine,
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

const VOID_SESSION_ONLY = "A credit note can only be voided in a signed-in session, not with an API token";

function voidReason(input: { reason?: unknown } | null | undefined) {
  const reason = typeof input?.reason === "string" ? input.reason.trim() : "";
  if (reason.length < 1 || reason.length > 500) throw new DomainError("VALIDATION", "reason must be 1 to 500 characters");
  return reason;
}

/** The order lines the note touches, each with what is invoiced without the note and the caps of matching.ts. */
async function loadVoidCapacity(tx: Tx, note: Invoice, orderId: string) {
  const touched = await tx.select({ poLineId: invoiceLines.poLineId }).from(invoiceLines).where(eq(invoiceLines.invoiceId, note.id));
  const ids = [...new Set(touched.flatMap((l) => (l.poLineId ? [l.poLineId] : [])))];
  if (ids.length === 0) return { lines: [] as VoidCapacityLine[], names: new Map<string, string>() };
  const rows = await tx.select().from(poLines).where(and(inArray(poLines.id, ids), eq(poLines.purchaseOrderId, orderId)));
  const prior = await loadPriorInvoicedByPoLine(tx, { id: note.id, purchaseOrderId: orderId }, rows);
  const received = await tx
    .select({ poLineId: receiptLines.poLineId, qty: receiptLines.quantityReceived })
    .from(receiptLines)
    .where(inArray(receiptLines.poLineId, ids));
  const receivedQty = new Map<string, number>();
  for (const r of received) receivedQty.set(r.poLineId, (receivedQty.get(r.poLineId) ?? 0) + r.qty);
  const lines = rows.map((p): VoidCapacityLine => {
    // addReceipt records service acceptance as a receipt line, so any receipt accepts the whole line.
    const orderedAmount = p.quantityOrdered * p.unitPriceMinor;
    if (p.kind === "SERVICE") {
      return { poLineId: p.id, kind: "SERVICE", invoiced: prior.amountByPoLine[p.id] ?? 0, ordered: orderedAmount, limit: receivedQty.has(p.id) ? orderedAmount : 0 };
    }
    return { poLineId: p.id, kind: "GOODS", invoiced: prior.qtyByPoLine[p.id] ?? 0, ordered: p.quantityOrdered, limit: receivedQty.get(p.id) ?? 0 };
  });
  return { lines, names: new Map(rows.map((p) => [p.id, p.description])) };
}

/** Taking the returned amount again must fit the budget the note's own rows sit on (archived or not), locked
 *  in ascending cost center id as consumeBudget does. A budget in another currency is refused, not guarded. */
async function assertBudgetTakesBack(tx: Tx, note: Invoice, credited: Invoice) {
  const own = await tx
    .select({
      budgetId: budgetReservations.budgetId,
      amountMinor: budgetReservations.amountMinor,
      costCenterId: budgets.costCenterId,
      yearMonth: budgets.yearMonth,
      currency: budgets.currency,
    })
    .from(budgetReservations)
    .innerJoin(budgets, eq(budgetReservations.budgetId, budgets.id))
    .where(eq(budgetReservations.invoiceId, note.id))
    .orderBy(budgets.costCenterId);
  for (const r of own) {
    const [{ name }] = await tx.select({ name: costCenters.name }).from(costCenters).where(eq(costCenters.id, r.costCenterId));
    if (r.currency !== credited.currency) {
      throw new DomainError("INVALID_STATE", `The budget for ${name} is in ${r.currency}, the invoice is in ${credited.currency}`);
    }
    await tx.execute(sql`SELECT id FROM budgets WHERE id = ${r.budgetId} FOR UPDATE`);
    const reservations = await tx.select().from(budgetReservations).where(eq(budgetReservations.budgetId, r.budgetId));
    const [{ budgetedMinor }] = await tx.select({ budgetedMinor: budgets.budgetedMinor }).from(budgets).where(eq(budgets.id, r.budgetId));
    const state = {
      entries: new Map([[`${r.costCenterId}::${r.yearMonth}`, { budgetedMinor, currency: r.currency, reservations: new Map(reservations.map((x) => [x.id, x.amountMinor])) }]]),
    };
    const result = budgetGuard(state, r.costCenterId, r.yearMonth, Money.of(-r.amountMinor, r.currency));
    if (result.status === "exceeded") {
      throw new DomainError("BUDGET_EXCEEDED", `Budget exceeded for ${name}: available ${result.availableMinor}`, {
        availableMinor: result.availableMinor,
        costCenterId: r.costCenterId,
        costCenter: name,
      });
    }
  }
}

/** FINANCE or ADMIN, not the approver. Lock order as matchCreditNote and approveCreditNote: note, credited invoice, order. */
export async function voidCreditNote(noteId: string, input: { reason?: unknown } | null, actorUserId: string) {
  assertSession(VOID_SESSION_ONLY);
  const reason = voidReason(input);
  return db.transaction(async (tx) => {
    const [note] = await tx.select().from(invoices).where(eq(invoices.id, noteId)).for("update");
    if (!note) throw new DomainError("NOT_FOUND", "Credit note not found");
    const [actor] = await tx.select({ role: users.role }).from(users).where(eq(users.id, actorUserId));
    const refusal = voidRefusal({ kind: note.kind, status: note.status, approvedById: note.approvedByUserId }, { id: actorUserId, role: actor?.role ?? "" });
    if (refusal === "WRONG_ROLE") throw new DomainError("FORBIDDEN", "Requires FINANCE or ADMIN role");
    if (refusal === "APPROVER") throw new DomainError("FORBIDDEN", "A credit note is voided by a second person, not by the one who approved it");
    if (refusal === "NOT_A_CREDIT_NOTE") throw new DomainError("INVALID_STATE", "Only a credit note can be voided");
    if (refusal === "NOT_APPROVED") throw new DomainError("INVALID_STATE", "Only an approved credit note can be voided");

    const [credited] = await tx.select().from(invoices).where(eq(invoices.id, note.creditedInvoiceId!)).for("update");
    if (note.purchaseOrderId) {
      await tx.execute(sql`SELECT id FROM purchase_orders WHERE id = ${note.purchaseOrderId} FOR UPDATE`);
    }
    const [live] = await tx
      .select({ id: paymentFileItems.id })
      .from(paymentFileItems)
      .innerJoin(paymentFiles, eq(paymentFileItems.paymentFileId, paymentFiles.id))
      .where(and(eq(paymentFileItems.invoiceId, credited.id), isNull(paymentFileItems.releasedAt), isNull(paymentFiles.cancelledAt)))
      .limit(1);
    if (live || credited.paymentStatus === "SCHEDULED") {
      throw new DomainError("INVALID_STATE", "Release the invoice from its payment file first");
    }

    if (credited.purchaseOrderId) {
      const { lines, names } = await loadVoidCapacity(tx, note, credited.purchaseOrderId);
      const problems = voidCapacityProblems(lines);
      if (problems.length > 0) {
        const named = problems.map((p) => `${names.get(p.poLineId) ?? p.poLineId} (invoiced ${p.invoiced}, allowed ${p.allowed})`).join(", ");
        throw new DomainError("INVALID_STATE", `The order quantity this credit note freed has been invoiced again: ${named}`, { problems });
      }
    } else {
      await assertBudgetTakesBack(tx, note, credited);
    }

    const closed = await tx
      .update(invoices)
      .set({ status: "VOIDED", closedAt: new Date(), closedByUserId: actorUserId, closeReason: reason })
      .where(and(eq(invoices.id, note.id), eq(invoices.status, "APPROVED")))
      .returning({ id: invoices.id });
    if (closed.length === 0) throw new DomainError("INVALID_STATE", "Only an approved credit note can be voided");
    await tx.delete(budgetReservations).where(eq(budgetReservations.invoiceId, note.id));
    await audit(tx, "invoice", note.id, "VOIDED", actorUserId, {
      from: "APPROVED",
      to: "VOIDED",
      reason,
      creditedInvoiceId: credited.id,
      ...(note.approvedByUserId === null ? { approverUnknown: true } : {}),
      ...(credited.paymentStatus === "PAID" ? { creditedInvoicePaid: true } : {}),
    });
    await tx.insert(integrationEvents).values({
      eventType: "CREDIT_NOTE_VOIDED",
      payload: {
        creditNoteId: note.id,
        creditNoteNumber: note.number,
        creditedInvoiceId: credited.id,
        creditedInvoiceNumber: credited.number,
        ...(await approvedTotals(tx, note)),
      },
    });
    return { status: "VOIDED" as const };
  });
}
