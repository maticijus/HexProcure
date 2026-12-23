import { and, asc, eq, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { retryDeadlock } from "@/lib/db/retry";
import { invoiceApprovals, invoices, users } from "@/lib/db/schema";
import { mayReject } from "@/domain/invoice-approval";
import { assertSession, audit, DomainError, type Tx } from "./shared";
import type { Invoice } from "./invoice-core";

/** One sentence for every role refusal, so the answer does not tell a known invoice from an unknown id. */
const REFUSED_ROLE = "Requires the role this invoice needs to be rejected";

/** The refusals in the order 403, 404, 409. FINANCE or ADMIN is checked before NOT_FOUND for a missing row, an invoice
 *  with an order and a credit note. Returns the row and the approval step the reject closes, if any. */
async function decide(tx: Tx, invoiceId: string, invoice: Invoice | undefined, actorRole: string, actorUserId: string) {
  const financeOrAdmin = actorRole === "FINANCE" || actorRole === "ADMIN";
  if (!financeOrAdmin && (!invoice || invoice.purchaseOrderId || invoice.kind === "CREDIT_NOTE")) {
    throw new DomainError("FORBIDDEN", REFUSED_ROLE);
  }
  if (!invoice) throw new DomainError("NOT_FOUND", "Invoice not found");
  const steps = await tx
    .select({ role: invoiceApprovals.approverRole, decidedById: invoiceApprovals.decidedByUserId, decidedAt: invoiceApprovals.decidedAt })
    .from(invoiceApprovals)
    .where(eq(invoiceApprovals.invoiceId, invoiceId))
    .orderBy(asc(invoiceApprovals.sequence));
  const decision = mayReject(
    {
      kind: invoice.kind,
      status: invoice.status,
      hasOrder: invoice.purchaseOrderId !== null,
      enteredById: invoice.createdByUserId,
      approvedById: invoice.approvedByUserId,
      steps: steps.map((s) => ({ role: s.role, decidedById: s.decidedAt === null ? null : s.decidedById })),
    },
    { id: actorUserId, role: actorRole },
  );
  if (decision.ok) return { row: invoice, step: decision.step };
  if (decision.reason === "WRONG_ROLE") throw new DomainError("FORBIDDEN", REFUSED_ROLE);
  throw new DomainError("INVALID_STATE", `This ${invoice.kind === "CREDIT_NOTE" ? "credit note" : "invoice"} is ${invoice.status} and cannot be rejected`);
}

/** Closes an invoice without an order (in MATCHED), an invoice with an order or a credit note that is not approved.
 *  No route reopens a rejected credit note; a rejected invoice can be resubmitted. No budget is touched: an invoice
 *  takes its budget at the last step only, a credit note returns it at approval only.
 *  Lock order. Every refusal runs first on a read without a lock, so a refused reject holds nothing. An open INVOICE
 *  with an order then takes the purchase order lock, the one a match takes, before its own row, so a match of a sibling
 *  invoice sees the committed reject. A credit note and an invoice without an order take their own row alone: a credit
 *  note match or void locks note, credited invoice, then order, and a credited invoice is APPROVED, so it is refused
 *  before any lock. Kind and order never change, APPROVED and VOIDED are final, and everything read before
 *  the lock is checked again under it, so the read picks the right locks. */
export async function rejectInvoice(invoiceId: string, input: { reason: unknown }, actorUserId: string) {
  assertSession("An invoice can only be rejected in a signed-in session, not with an API token");
  const reason = typeof input.reason === "string" ? input.reason.trim() : "";
  if (reason.length < 1 || reason.length > 500) throw new DomainError("VALIDATION", "reason must be 1 to 500 characters");
  return retryDeadlock(() => db.transaction(async (tx) => {
    const [actor] = await tx.select({ role: users.role }).from(users).where(eq(users.id, actorUserId));
    const actorRole = actor?.role ?? "";
    const [unlocked] = await tx.select().from(invoices).where(eq(invoices.id, invoiceId));
    const { row: peek } = await decide(tx, invoiceId, unlocked, actorRole, actorUserId);
    if (peek.kind === "INVOICE" && peek.purchaseOrderId) {
      await tx.execute(sql`SELECT id FROM purchase_orders WHERE id = ${peek.purchaseOrderId} FOR UPDATE`);
    }
    const [locked] = await tx.select().from(invoices).where(eq(invoices.id, invoiceId)).for("update");
    const { row: invoice, step } = await decide(tx, invoiceId, locked, actorRole, actorUserId);
    if (invoice.kind !== peek.kind || invoice.purchaseOrderId !== peek.purchaseOrderId) {
      throw new DomainError("INVALID_STATE", "The invoice changed while it was being rejected");
    }
    const closed = await tx
      .update(invoices)
      .set({ status: "REJECTED", closedAt: new Date(), closedByUserId: actorUserId, closeReason: reason })
      .where(and(eq(invoices.id, invoiceId), eq(invoices.status, invoice.status)))
      .returning({ id: invoices.id });
    if (closed.length === 0) throw new DomainError("INVALID_STATE", "The invoice changed while it was being rejected");
    await audit(tx, "invoice", invoiceId, "REJECTED", actorUserId, {
      from: invoice.status,
      to: "REJECTED",
      reason,
      step,
    });
    return { status: "REJECTED" as const };
  }));
}
