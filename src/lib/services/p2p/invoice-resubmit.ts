import { and, asc, eq, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { invoiceApprovals, invoiceLines, invoices } from "@/lib/db/schema";
import { mayResubmit } from "@/domain/invoice-resubmit";
import { resolvePaymentTerms } from "@/domain/dates";
import { assertSession, audit, DomainError, pgError, pgErrorCode } from "./shared";
import { loadApprovalChain } from "./approval-chain";
import { assertFinanceOrAdmin } from "./invoice-payment";
import type { CreateInvoiceInput } from "./invoice-core";
import { assertActiveCostCenters, assertInvoiceLinesBelongToPo, assertLineCap, validateInvoiceInput, validateWithoutOrder } from "./invoices";

/** The body arrives untyped from the route: refuse a field of the wrong type with its name before any comparison. */
function assertBodyTypes(input: CreateInvoiceInput) {
  if (input.kind === "CREDIT_NOTE" || input.creditedInvoiceId != null) {
    throw new DomainError("VALIDATION", "A resubmit takes the body of an invoice, not of a credit note");
  }
  if (input.kind != null && input.kind !== "INVOICE") throw new DomainError("VALIDATION", "kind must be INVOICE or CREDIT_NOTE");
  if (typeof input.supplierId !== "string") throw new DomainError("VALIDATION", "supplierId must be a string");
  if (input.purchaseOrderId != null && typeof input.purchaseOrderId !== "string") {
    throw new DomainError("VALIDATION", "purchaseOrderId must be a string or null");
  }
  if (input.currency != null && typeof input.currency !== "string") throw new DomainError("VALIDATION", "currency must be a 3-letter code");
}

/** The refusals of the stored row: 409 for a kind or status that cannot be resubmitted, then 403 for another person. */
function assertResubmittable(row: typeof invoices.$inferSelect, actorUserId: string) {
  if (row.kind !== "INVOICE" || row.status !== "REJECTED") {
    throw new DomainError("INVALID_STATE", `This ${row.kind === "CREDIT_NOTE" ? "credit note" : "invoice"} is ${row.status} and cannot be resubmitted`);
  }
  const viewer = { id: actorUserId, role: "" };
  if (!mayResubmit({ kind: row.kind, status: row.status, enteredById: row.createdByUserId }, viewer)) {
    throw new DomainError("FORBIDDEN", "Only the person who entered a rejected invoice can resubmit it");
  }
}

/** The three that never change on a resubmit: a different supplier, order or currency is a new invoice. */
function assertSameIdentity(row: typeof invoices.$inferSelect, input: CreateInvoiceInput) {
  const same = (a: string | null | undefined, b: string | null) => (a ?? null)?.toLowerCase() === b?.toLowerCase();
  if (!same(input.supplierId, row.supplierId)) throw new DomainError("VALIDATION", "The supplier of an invoice cannot change on a resubmit");
  if (!same(input.purchaseOrderId, row.purchaseOrderId)) {
    throw new DomainError("VALIDATION", "The purchase order of an invoice cannot change on a resubmit");
  }
  if (input.currency != null && input.currency.toUpperCase() !== row.currency) {
    throw new DomainError("VALIDATION", "The currency of an invoice cannot change on a resubmit");
  }
}

/** Opens a REJECTED invoice again with new content, for the person who entered it. The old approval round goes
 *  into the audit row; the new one starts from step one. No budget row and no integration event: an invoice takes
 *  its budget at the last approval step only.
 *  Lock order is the one of rejectInvoice. Every refusal (404, 409, 403) runs first on a read without a lock, so a
 *  refused resubmit holds nothing: an APPROVED invoice is the credited invoice of a credit note match or void, which
 *  locks note, credited invoice, then order, and taking the order first here would deadlock it. Only an eligible
 *  REJECTED invoice with an order then takes the purchase order row (the reopened invoice counts again in the sums
 *  per order line, so a match of a sibling must see it committed), then the invoice row; one without an order takes
 *  its row alone. A REJECTED invoice has no open credit note. Every refusal is checked again under the locks. */
export async function resubmitInvoice(invoiceId: string, input: CreateInvoiceInput, actorUserId: string) {
  assertSession("An invoice can only be resubmitted in a signed-in session, not with an API token");
  assertLineCap(input.lines);
  return db.transaction(async (tx) => {
    await assertFinanceOrAdmin(tx, actorUserId);
    const [peek] = await tx.select().from(invoices).where(eq(invoices.id, invoiceId));
    if (!peek) throw new DomainError("NOT_FOUND", "Invoice not found");
    assertResubmittable(peek, actorUserId);
    if (peek.purchaseOrderId) {
      await tx.execute(sql`SELECT id FROM purchase_orders WHERE id = ${peek.purchaseOrderId} FOR UPDATE`);
    }
    const [row] = await tx.select().from(invoices).where(eq(invoices.id, invoiceId)).for("update");
    if (!row) throw new DomainError("NOT_FOUND", "Invoice not found");
    if (row.kind !== peek.kind || row.purchaseOrderId !== peek.purchaseOrderId) {
      throw new DomainError("INVALID_STATE", "The invoice changed while it was being resubmitted");
    }
    assertResubmittable(row, actorUserId);

    assertBodyTypes(input);
    assertSameIdentity(row, input);
    const number = validateInvoiceInput(input);
    const withoutOrder = row.purchaseOrderId ? null : validateWithoutOrder(input);
    const terms = resolvePaymentTerms(
      { issueDate: null, dueDate: null, paymentTermsDays: null },
      { issueDate: input.issueDate, dueDate: input.dueDate, paymentTermsDays: input.paymentTermsDays },
    );
    if (!terms.ok) throw new DomainError("VALIDATION", terms.message);

    let chain: Awaited<ReturnType<typeof loadApprovalChain>> = [];
    if (row.purchaseOrderId) {
      await assertInvoiceLinesBelongToPo(tx, row.purchaseOrderId, input.lines);
    } else {
      await assertActiveCostCenters(tx, input.lines);
      chain = await loadApprovalChain(tx, withoutOrder!.currency, withoutOrder!.netMinor).catch((error: Error) => {
        throw error instanceof DomainError ? error : new DomainError("INVALID_STATE", error.message);
      });
    }

    const oldSteps = await tx
      .select({ role: invoiceApprovals.approverRole, decidedById: invoiceApprovals.decidedByUserId, decidedAt: invoiceApprovals.decidedAt })
      .from(invoiceApprovals)
      .where(eq(invoiceApprovals.invoiceId, invoiceId))
      .orderBy(asc(invoiceApprovals.sequence));

    const status = row.purchaseOrderId ? ("PENDING" as const) : ("MATCHED" as const);
    let updated: typeof invoices.$inferSelect[];
    try {
      updated = await tx
        .update(invoices)
        .set({
          number,
          status,
          statedTaxMinor: input.statedTaxMinor ?? null,
          ...terms.terms,
          exceptions: [],
          closedAt: null,
          closedByUserId: null,
          closeReason: null,
        })
        .where(and(eq(invoices.id, invoiceId), eq(invoices.status, "REJECTED")))
        .returning();
    } catch (error) {
      if (pgErrorCode(error) === "23505" && pgError(error).constraint === "invoice_supplier_number_uq") {
        throw new DomainError("INVALID_STATE", "Another open document of this supplier has this number");
      }
      throw error;
    }
    if (updated.length === 0) throw new DomainError("INVALID_STATE", "The invoice changed while it was being resubmitted");

    await tx.delete(invoiceLines).where(eq(invoiceLines.invoiceId, invoiceId));
    await tx.insert(invoiceLines).values(
      input.lines.map((l) => ({
        invoiceId,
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
    await tx.delete(invoiceApprovals).where(eq(invoiceApprovals.invoiceId, invoiceId));
    if (chain.length > 0) {
      await tx.insert(invoiceApprovals).values(
        chain.map((step, sequence) => ({ invoiceId, ruleId: step.ruleId, approverRole: step.approverRole, sequence })),
      );
    }
    await audit(tx, "invoice", invoiceId, "RESUBMITTED", actorUserId, {
      from: "REJECTED",
      to: status,
      previousRound: {
        rejectedBy: row.closedByUserId,
        rejectedAt: row.closedAt?.toISOString() ?? null,
        reason: row.closeReason,
        steps: oldSteps.map((s) => ({ role: s.role, decidedById: s.decidedById, decidedAt: s.decidedAt?.toISOString() ?? null })),
      },
    });
    return updated[0];
  });
}
