import { and, eq, inArray, isNull, lte, ne, or } from "drizzle-orm";
import { db } from "@/lib/db";
import { invoices, paymentFileItems, users } from "@/lib/db/schema";
import { isValidIsoDate, resolvePaymentTerms } from "@/domain/dates";
import { todayIso } from "@/lib/timezone";
import { assertSession as refuseApiToken, audit, DomainError, type Tx } from "./shared";

export interface InvoiceTermsInput {
  issueDate?: string | null;
  dueDate?: string | null;
  paymentTermsDays?: number | null;
}

/** Payment terms and payments are a human sign-off: no API token, not even legacy:full, passes. */
export function assertSession() {
  refuseApiToken("Payment terms and payments can only be changed in a FINANCE or ADMIN session");
}

export async function assertFinanceOrAdmin(tx: Tx, actorUserId: string) {
  const [actor] = await tx.select({ role: users.role }).from(users).where(eq(users.id, actorUserId));
  if (!actor || (actor.role !== "FINANCE" && actor.role !== "ADMIN")) {
    throw new DomainError("FORBIDDEN", "Requires FINANCE or ADMIN role");
  }
}

const CLOSED_TERMS = "Terms cannot change on a rejected or voided invoice";

const paymentFields = {
  id: invoices.id,
  issueDate: invoices.issueDate,
  dueDate: invoices.dueDate,
  paymentTermsDays: invoices.paymentTermsDays,
  paymentStatus: invoices.paymentStatus,
  paidOn: invoices.paidOn,
};

async function missOrState(tx: Tx, invoiceId: string, message: string, paidOn?: string): Promise<never> {
  const [row] = await tx.select({ kind: invoices.kind, status: invoices.status, paymentStatus: invoices.paymentStatus, issueDate: invoices.issueDate }).from(invoices).where(eq(invoices.id, invoiceId));
  if (!row) throw new DomainError("NOT_FOUND", "Invoice not found");
  if (row.kind === "CREDIT_NOTE") throw new DomainError("INVALID_STATE", "A credit note has no payment terms and cannot be paid");
  if (paidOn && row.status === "APPROVED" && row.paymentStatus !== "PAID" && row.issueDate && paidOn < row.issueDate) {
    throw new DomainError("VALIDATION", "paidOn must not be before the invoice issue date");
  }
  throw new DomainError("INVALID_STATE", message);
}

/** Issue date, due date and terms. The row lock makes "refused when PAID" safe against a concurrent payment. */
export async function setInvoiceTerms(invoiceId: string, input: InvoiceTermsInput, actorUserId: string) {
  assertSession();
  return db.transaction(async (tx) => {
    await assertFinanceOrAdmin(tx, actorUserId);
    const [current] = await tx.select().from(invoices).where(eq(invoices.id, invoiceId)).for("update");
    if (!current) throw new DomainError("NOT_FOUND", "Invoice not found");
    if (current.paymentStatus === "PAID") {
      throw new DomainError("INVALID_STATE", "Terms cannot change on a PAID invoice; undo the payment first");
    }
    if (current.closedAt !== null) throw new DomainError("INVALID_STATE", CLOSED_TERMS);
    const resolved = resolvePaymentTerms(current, input);
    if (!resolved.ok) throw new DomainError("VALIDATION", resolved.message);
    const [updated] = await tx
      .update(invoices)
      .set(resolved.terms)
      .where(and(eq(invoices.id, invoiceId), eq(invoices.kind, "INVOICE"), ne(invoices.paymentStatus, "PAID"), isNull(invoices.closedAt)))
      .returning(paymentFields);
    if (!updated) return missOrState(tx, invoiceId, "Terms cannot change on a PAID invoice; undo the payment first");
    await audit(tx, "invoice", invoiceId, "PAYMENT_TERMS_SET", actorUserId, resolved.terms as unknown as Record<string, unknown>);
    return updated;
  });
}

/** One conditional UPDATE is the lock: a concurrent second payment matches zero rows. */
export async function recordInvoicePayment(invoiceId: string, paidOn: string, actorUserId: string) {
  assertSession();
  if (typeof paidOn !== "string" || !isValidIsoDate(paidOn)) {
    throw new DomainError("VALIDATION", "paidOn must be a calendar date as YYYY-MM-DD");
  }
  if (paidOn > todayIso()) throw new DomainError("VALIDATION", "paidOn must not be in the future");
  return db.transaction(async (tx) => {
    await assertFinanceOrAdmin(tx, actorUserId);
    const [paid] = await tx
      .update(invoices)
      .set({ paymentStatus: "PAID", paidOn })
      .where(and(eq(invoices.id, invoiceId), eq(invoices.kind, "INVOICE"), eq(invoices.status, "APPROVED"), inArray(invoices.paymentStatus, ["UNPAID", "SCHEDULED"]), or(isNull(invoices.issueDate), lte(invoices.issueDate, paidOn))))
      .returning(paymentFields);
    if (!paid) return missOrState(tx, invoiceId, "Only APPROVED invoices that are not yet paid can be marked paid", paidOn);
    await audit(tx, "invoice", invoiceId, "PAYMENT_RECORDED", actorUserId, { paidOn });
    return paid;
  });
}

export async function revertInvoicePayment(invoiceId: string, actorUserId: string) {
  assertSession();
  return db.transaction(async (tx) => {
    await assertFinanceOrAdmin(tx, actorUserId);
    const [before] = await tx.select({ paidOn: invoices.paidOn }).from(invoices).where(eq(invoices.id, invoiceId)).for("update");
    const [live] = await tx.select({ id: paymentFileItems.id }).from(paymentFileItems).where(and(eq(paymentFileItems.invoiceId, invoiceId), isNull(paymentFileItems.releasedAt))).limit(1);
    const [reverted] = await tx
      .update(invoices)
      .set({ paymentStatus: live ? "SCHEDULED" : "UNPAID", paidOn: null })
      .where(and(eq(invoices.id, invoiceId), eq(invoices.kind, "INVOICE"), eq(invoices.status, "APPROVED"), eq(invoices.paymentStatus, "PAID")))
      .returning(paymentFields);
    if (!reverted) return missOrState(tx, invoiceId, "Only the payment of an APPROVED, PAID invoice can be undone");
    await audit(tx, "invoice", invoiceId, "PAYMENT_REVERTED", actorUserId, { paidOn: before?.paidOn ?? null });
    return reverted;
  });
}
