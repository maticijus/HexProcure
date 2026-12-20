import { and, asc, eq, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { invoiceApprovals, invoices, users } from "@/lib/db/schema";
import { mayReject } from "@/domain/invoice-approval";
import { assertSession, audit, DomainError } from "./shared";
import { assertFinanceOrAdmin } from "./invoice-payment";

/** One sentence for every role refusal, so the answer does not tell a known invoice from an unknown id. */
const REFUSED_ROLE = "Requires FINANCE or ADMIN role, or the role of the current approval step";

/** Closes an invoice without an order (in MATCHED), an invoice with an order or a credit note that is not approved.
 *  REJECTED is final. No budget is touched: an invoice takes its budget at the last step only, a credit note
 *  returns it at approval only. An invoice with an order takes the purchase order lock first, the one a match
 *  takes, then its own row, so a match of a sibling invoice sees the committed reject and the two cannot deadlock. */
export async function rejectInvoice(invoiceId: string, input: { reason: unknown }, actorUserId: string) {
  assertSession("An invoice can only be rejected in a signed-in session, not with an API token");
  const reason = typeof input.reason === "string" ? input.reason.trim() : "";
  if (reason.length < 1 || reason.length > 500) throw new DomainError("VALIDATION", "reason must be 1 to 500 characters");
  return db.transaction(async (tx) => {
    const [peek] = await tx.select({ purchaseOrderId: invoices.purchaseOrderId }).from(invoices).where(eq(invoices.id, invoiceId));
    if (peek?.purchaseOrderId) await tx.execute(sql`SELECT id FROM purchase_orders WHERE id = ${peek.purchaseOrderId} FOR UPDATE`);
    const [invoice] = await tx.select().from(invoices).where(eq(invoices.id, invoiceId)).for("update");
    if (!invoice || invoice.purchaseOrderId || invoice.kind === "CREDIT_NOTE") {
      await assertFinanceOrAdmin(tx, actorUserId).catch(() => {
        throw new DomainError("FORBIDDEN", REFUSED_ROLE);
      });
    }
    if (!invoice) throw new DomainError("NOT_FOUND", "Invoice not found");
    const steps = await tx
      .select({ role: invoiceApprovals.approverRole, decidedById: invoiceApprovals.decidedByUserId, decidedAt: invoiceApprovals.decidedAt })
      .from(invoiceApprovals)
      .where(eq(invoiceApprovals.invoiceId, invoiceId))
      .orderBy(asc(invoiceApprovals.sequence));
    const [actor] = await tx.select({ role: users.role }).from(users).where(eq(users.id, actorUserId));
    const decision = mayReject(
      {
        kind: invoice.kind,
        status: invoice.status,
        hasOrder: invoice.purchaseOrderId !== null,
        enteredById: invoice.createdByUserId,
        approvedById: invoice.approvedByUserId,
        steps: steps.map((s) => ({ role: s.role, decidedById: s.decidedAt === null ? null : s.decidedById })),
      },
      { id: actorUserId, role: actor?.role ?? "" },
    );
    if (!decision.ok) {
      if (decision.reason === "WRONG_ROLE") {
        throw new DomainError("FORBIDDEN", REFUSED_ROLE);
      }
      throw new DomainError("INVALID_STATE", `This ${invoice.kind === "CREDIT_NOTE" ? "credit note" : "invoice"} is ${invoice.status} and cannot be rejected`);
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
      step: decision.step,
    });
    return { status: "REJECTED" as const };
  });
}
