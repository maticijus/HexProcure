import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { budgetReservations, costCenters, integrationEvents, invoiceApprovals, invoiceLines, invoices, poLines, purchaseOrders, suppliers, users } from "@/lib/db/schema";
import { matchInvoice } from "@/domain/matching";
import { stepDecision } from "@/domain/invoice-approval";
import { invoiceTaxSummary } from "@/domain/invoice-tax";
import { guard as budgetGuard } from "@/domain/budget";
import { MAX_MINOR_AMOUNT, Money } from "@/domain/money";
import { resolvePaymentTerms, type PaymentTerms } from "@/domain/dates";
import { isUuid } from "@/lib/ids";
import { MAX_EINVOICE_LINES, TAX_CATEGORY_CODES } from "@/domain/einvoice";
import { currentTokenAttribution } from "@/lib/services/actor-context";
import { assertFinanceOrAdmin } from "./invoice-payment";
import { countEligibleApprovers } from "./eligible-approvers";
import { loadApprovalChain } from "./approval-chain";
import { loadBudgetStateWithin } from "./purchase-orders";
import { assertSession, audit, DomainError, loadNetByCostCenter, type Tx } from "./shared";
import { createCreditNote, matchCreditNote, approveCreditNote } from "./credit-notes";
import { assertNotBlocked } from "../invoice-rules-check";
import { approvedTotals, claimMatched, insertInvoiceWithLines, loadAcceptedServiceByPoLine, loadPriorInvoicedByPoLine, loadReceivedQtyByPoLine, matchRefusal, recordMatch, type CreateInvoiceInput, type Invoice, type InvoiceInputLine, type PoLineRow } from "./invoice-core";

export { COMMITTED_INVOICE_STATUSES } from "./invoice-core";
export type { CreateInvoiceInput } from "./invoice-core";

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
  if (line.amountMinor !== undefined && line.amountMinor > MAX_MINOR_AMOUNT) {
    throw new DomainError("VALIDATION", `line ${i}: amountMinor must be at most ${MAX_MINOR_AMOUNT}`);
  }
  const rate = line.taxRateBps;
  if (rate !== undefined && rate !== null && (!Number.isInteger(rate) || rate < 0 || rate > 10_000)) {
    throw new DomainError("VALIDATION", `line ${i}: taxRateBps must be an integer from 0 to 10000`);
  }
  const category = line.taxCategory;
  if (category !== undefined && category !== null && !(TAX_CATEGORY_CODES as readonly unknown[]).includes(category)) {
    throw new DomainError("VALIDATION", `line ${i}: taxCategory must be null or one of ${TAX_CATEGORY_CODES.join(", ")}`);
  }
  for (const field of ["poLineId", "costCenterId"] as const) {
    if (line[field] != null && typeof line[field] !== "string") {
      throw new DomainError("VALIDATION", `line ${i}: ${field} must be a string`);
    }
  }
  const { description } = line;
  if (description !== undefined && description !== null) {
    if (typeof description !== "string" || description.trim().length < 1 || description.trim().length > 500) {
      throw new DomainError("VALIDATION", `line ${i}: description must be 1 to 500 characters`);
    }
  }
}

/** Runs before any database work: a very long list would fail in the driver as a 500. The cap of the e-invoice reader. */
export function assertLineCap(lines: unknown) {
  if (Array.isArray(lines) && lines.length > MAX_EINVOICE_LINES) {
    throw new DomainError("VALIDATION", `an invoice takes at most ${MAX_EINVOICE_LINES} lines`);
  }
}

/** The net total and the upper-case currency of an invoice that has no purchase order. */
export function validateWithoutOrder(input: CreateInvoiceInput): { currency: string; netMinor: number } {
  let currency: string;
  try {
    currency = Money.of(0, typeof input.currency === "string" ? input.currency : "").currency;
  } catch {
    throw new DomainError("VALIDATION", "currency must be a 3-letter code on an invoice without a purchase order");
  }
  if (!input.issueDate) {
    throw new DomainError("VALIDATION", "issueDate is required on an invoice without a purchase order");
  }
  let netMinor = 0;
  for (const [i, line] of input.lines.entries()) {
    if (!line.description) throw new DomainError("VALIDATION", `line ${i}: description is required`);
    if (typeof line.costCenterId !== "string" || !isUuid(line.costCenterId)) {
      throw new DomainError("VALIDATION", `line ${i}: costCenterId is required`);
    }
    if (line.poLineId != null || line.amountMinor != null) {
      throw new DomainError("VALIDATION", `line ${i}: poLineId and amountMinor need a purchase order`);
    }
    netMinor += line.quantity! * line.unitPriceMinor!;
  }
  if (netMinor > MAX_MINOR_AMOUNT) {
    throw new DomainError("VALIDATION", `the invoice total must be at most ${MAX_MINOR_AMOUNT} minor units`);
  }
  return { currency, netMinor };
}

export function validateInvoiceTax(input: CreateInvoiceInput) {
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

function validateKind(input: CreateInvoiceInput): "INVOICE" | "CREDIT_NOTE" {
  const kind = input.kind ?? "INVOICE";
  if (kind !== "INVOICE" && kind !== "CREDIT_NOTE") {
    throw new DomainError("VALIDATION", "kind must be INVOICE or CREDIT_NOTE");
  }
  if (kind === "INVOICE") {
    if (input.creditedInvoiceId != null) {
      throw new DomainError("VALIDATION", "creditedInvoiceId is only allowed on a credit note");
    }
    return kind;
  }
  if (typeof input.creditedInvoiceId !== "string" || !isUuid(input.creditedInvoiceId)) {
    throw new DomainError("VALIDATION", "creditedInvoiceId is required on a credit note");
  }
  if (input.dueDate != null || input.paymentTermsDays != null) {
    throw new DomainError("VALIDATION", "a credit note has no payment terms");
  }
  return kind;
}

/** The body arrives untyped from the route: a field of the wrong type is a 400 with its name, never a TypeError. */
function assertHeaderTypes(input: CreateInvoiceInput) {
  const strings = ["supplierId", "number", "purchaseOrderId", "creditedInvoiceId", "currency", "issueDate", "dueDate"] as const;
  for (const field of strings) {
    if (input[field] != null && typeof input[field] !== "string") {
      throw new DomainError("VALIDATION", `${field} must be a string${field === "supplierId" || field === "number" ? "" : " or null"}`);
    }
  }
  if (input.paymentTermsDays != null && typeof input.paymentTermsDays !== "number") {
    throw new DomainError("VALIDATION", "paymentTermsDays must be a number or null");
  }
  if (input.lines != null && !Array.isArray(input.lines)) throw new DomainError("VALIDATION", "lines must be a list");
  if (Array.isArray(input.lines) && input.lines.some((l) => typeof l !== "object" || l === null || Array.isArray(l))) {
    throw new DomainError("VALIDATION", "every invoice line must be an object");
  }
}

export function validateInvoiceInput(input: CreateInvoiceInput): string {
  assertHeaderTypes(input);
  if (!input.supplierId) throw new DomainError("VALIDATION", "supplierId is required");
  const number = input.number?.trim();
  if (!number) throw new DomainError("VALIDATION", "number is required");
  if (!Array.isArray(input.lines) || input.lines.length === 0) {
    throw new DomainError("VALIDATION", "at least one invoice line is required");
  }
  input.lines.forEach((line, i) => validateInvoiceLine(line, i));
  if (input.kind !== "CREDIT_NOTE" && input.purchaseOrderId && input.lines.some((l) => l.costCenterId != null)) {
    throw new DomainError("VALIDATION", "costCenterId is only allowed on an invoice without a purchase order");
  }
  validateInvoiceTax(input);
  return number;
}

export async function assertInvoiceLinesBelongToPo(tx: Tx, purchaseOrderId: string, lines: InvoiceInputLine[]) {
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

async function createFromOrder(
  tx: Tx,
  input: CreateInvoiceInput & { purchaseOrderId: string },
  number: string,
  terms: PaymentTerms,
  actorUserId: string,
) {
  const [po] = await tx.select().from(purchaseOrders).where(eq(purchaseOrders.id, input.purchaseOrderId));
  if (!po) throw new DomainError("NOT_FOUND", "PO not found");
  if (po.supplierId !== input.supplierId) {
    throw new DomainError("VALIDATION", "supplierId does not match the PO supplier");
  }
  await assertInvoiceLinesBelongToPo(tx, po.id, input.lines);
  return insertInvoiceWithLines(
    tx,
    {
      supplierId: po.supplierId,
      purchaseOrderId: po.id,
      currency: po.currency,
      number,
      status: "PENDING",
      statedTaxMinor: input.statedTaxMinor ?? null,
    },
    input.lines,
    terms,
    actorUserId,
  );
}

export async function assertActiveCostCenters(tx: Tx, lines: InvoiceInputLine[]) {
  const ids = [...new Set(lines.map((l) => l.costCenterId!))];
  const rows = await tx
    .select({ id: costCenters.id })
    .from(costCenters)
    .where(and(inArray(costCenters.id, ids), isNull(costCenters.archivedAt)));
  const active = new Set(rows.map((r) => r.id));
  for (const [i, line] of lines.entries()) {
    if (!active.has(line.costCenterId!.toLowerCase())) {
      throw new DomainError("VALIDATION", `line ${i}: costCenterId is not an active cost center`);
    }
  }
}

/** Nothing to match against, so it is stored as MATCHED: coded and waiting for its approval steps. */
async function createWithoutOrder(
  tx: Tx,
  input: CreateInvoiceInput,
  { currency, netMinor }: { currency: string; netMinor: number },
  number: string,
  terms: PaymentTerms,
  actorUserId: string,
) {
  const [supplier] = await tx.select({ id: suppliers.id }).from(suppliers).where(eq(suppliers.id, input.supplierId));
  if (!supplier) throw new DomainError("NOT_FOUND", "Supplier not found");
  await assertActiveCostCenters(tx, input.lines);
  const chain = await loadApprovalChain(tx, currency, netMinor).catch((error: Error) => {
    // The domain throws plain errors for "no rule matches" and for a broken rule set.
    throw error instanceof DomainError ? error : new DomainError("INVALID_STATE", error.message);
  });
  const invoice = await insertInvoiceWithLines(
    tx,
    {
      supplierId: supplier.id,
      purchaseOrderId: null,
      currency,
      number,
      status: "MATCHED",
      statedTaxMinor: input.statedTaxMinor ?? null,
    },
    input.lines,
    terms,
    actorUserId,
  );
  await tx.insert(invoiceApprovals).values(
    chain.map((step, sequence) => ({
      invoiceId: invoice.id,
      ruleId: step.ruleId,
      approverRole: step.approverRole,
      sequence,
    })),
  );
  return invoice;
}

export async function createInvoice(input: CreateInvoiceInput, actorUserId: string) {
  assertLineCap(input.lines);
  const kind = validateKind(input);
  const number = validateInvoiceInput(input);
  const withoutOrder = kind === "CREDIT_NOTE" || input.purchaseOrderId ? null : validateWithoutOrder(input);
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
    await assertFinanceOrAdmin(tx, actorUserId);
    if (kind === "CREDIT_NOTE") return createCreditNote(tx, input, number, terms.terms, actorUserId);
    if (withoutOrder) return createWithoutOrder(tx, input, withoutOrder, number, terms.terms, actorUserId);
    const order = { ...input, purchaseOrderId: input.purchaseOrderId! };
    return createFromOrder(tx, order, number, terms.terms, actorUserId);
  });
}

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

export async function matchInvoiceById(invoiceId: string, actorUserId: string) {
  return db.transaction(async (tx) => {
    const [invoice] = await tx.select().from(invoices).where(eq(invoices.id, invoiceId));
    if (!invoice) throw new DomainError("NOT_FOUND", "Invoice not found");
    if (invoice.kind === "CREDIT_NOTE") return matchCreditNote(tx, invoiceId, actorUserId);
    const { purchaseOrderId } = invoice;
    if (!purchaseOrderId) {
      throw new DomainError("INVALID_STATE", "An invoice without a purchase order has nothing to match");
    }
    const refusal = matchRefusal(invoice.status);
    if (refusal) throw new DomainError("INVALID_STATE", refusal);

    // PO row lock serializes matches so the prior-invoiced caps see committed sibling invoices.
    await tx.execute(sql`SELECT id FROM purchase_orders WHERE id = ${purchaseOrderId} FOR UPDATE`);

    const invLines = await tx.select().from(invoiceLines).where(eq(invoiceLines.invoiceId, invoiceId));
    const poLineRows = await loadPoLinesForInvoice(tx, invLines, purchaseOrderId);
    const receivedQtyByPoLine = await loadReceivedQtyByPoLine(tx, poLineRows);
    const acceptedAmountByPoLine = await loadAcceptedServiceByPoLine(tx, poLineRows);
    const prior = await loadPriorInvoicedByPoLine(tx, { id: invoice.id, purchaseOrderId }, poLineRows);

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

    return recordMatch(tx, invoice, result.exceptions, actorUserId);
  });
}

export async function approveInvoice(invoiceId: string, actorUserId: string) {
  assertSession("Invoices can only be approved in a signed-in session, not with an API token");
  return db.transaction(async (tx) => {
    // Row lock: concurrent approvers of one invoice take turns. Budget rows are locked after it.
    const [invoice] = await tx.select().from(invoices).where(eq(invoices.id, invoiceId)).for("update");
    // An invoice without an order is gated by the role of its current step instead.
    if (!invoice || invoice.purchaseOrderId || invoice.kind === "CREDIT_NOTE") await assertFinanceOrAdmin(tx, actorUserId);
    if (!invoice) throw new DomainError("NOT_FOUND", "Invoice not found");
    if (invoice.kind === "CREDIT_NOTE") return approveCreditNote(tx, invoice, actorUserId);
    if (!invoice.purchaseOrderId) return approveStep(tx, invoice, actorUserId);

    if (invoice.status === "MATCHED") await assertNotBlocked(tx, invoice);
    await claimMatched(tx, invoiceId, actorUserId);
    await emitInvoiceApproved(tx, invoice);
    return { status: "APPROVED" as const };
  });
}

const PERSON_RULE_SENTENCE = {
  ENTERED_BY_ACTOR: "The person who entered an invoice cannot approve it",
  DECIDED_EARLIER_STEP: "One person cannot decide two steps of one invoice",
} as const;

async function approveStep(tx: Tx, invoice: Invoice, actorUserId: string) {
  if (invoice.status !== "MATCHED") {
    throw new DomainError("INVALID_STATE", "Only MATCHED invoices can be approved");
  }
  const rows = await tx
    .select()
    .from(invoiceApprovals)
    .where(eq(invoiceApprovals.invoiceId, invoice.id))
    .orderBy(asc(invoiceApprovals.sequence));
  const open = rows.filter((r) => r.decidedAt === null);
  const [step] = open;
  if (!step) throw new DomainError("INVALID_STATE", "No approval step is waiting");
  const [actor] = await tx.select({ role: users.role }).from(users).where(eq(users.id, actorUserId));
  const decision = stepDecision(
    {
      kind: "INVOICE",
      status: "MATCHED",
      hasOrder: false,
      enteredById: invoice.createdByUserId,
      approvedById: invoice.approvedByUserId,
      steps: rows.map((r) => ({ role: r.approverRole, decidedById: r.decidedAt === null ? null : r.decidedByUserId })),
    },
    { id: actorUserId, role: actor?.role ?? "" },
  );
  if (!decision.ok) {
    if (decision.reason === "WRONG_ROLE") throw new DomainError("FORBIDDEN", `Requires ${step.approverRole} or ADMIN role`);
    const excluded = [
      ...(invoice.createdByUserId ? [invoice.createdByUserId] : []),
      ...rows.filter((r) => r.sequence < step.sequence && r.decidedByUserId).map((r) => r.decidedByUserId!),
    ];
    const none = (await countEligibleApprovers(tx, step.approverRole, excluded)) === 0;
    throw new DomainError(
      "FORBIDDEN",
      PERSON_RULE_SENTENCE[decision.reason] +
        (none ? `. No other active user holds the role ${step.approverRole} or ADMIN: add one to approve this invoice` : ""),
    );
  }
  await assertNotBlocked(tx, invoice);
  const stamped = await tx
    .update(invoiceApprovals)
    .set({ decidedByUserId: actorUserId, decidedAt: new Date() })
    .where(and(eq(invoiceApprovals.id, step.id), isNull(invoiceApprovals.decidedAt)))
    .returning({ id: invoiceApprovals.id });
  if (stamped.length === 0) throw new DomainError("INVALID_STATE", "This approval step is already decided");
  const unknown = invoice.createdByUserId === null ? { enteredByUnknown: true } : {};
  await audit(tx, "invoice", invoice.id, "APPROVAL_STEP_APPROVED", actorUserId, {
    sequence: step.sequence,
    approverRole: step.approverRole,
    ...unknown,
  });
  if (open.length > 1) return { status: "MATCHED" as const, pendingSteps: open.length - 1 };

  await consumeBudget(tx, invoice);
  const approved = await tx
    .update(invoices)
    .set({ status: "APPROVED", approvedByUserId: actorUserId })
    .where(and(eq(invoices.id, invoice.id), eq(invoices.status, "MATCHED")))
    .returning({ id: invoices.id });
  if (approved.length === 0) throw new DomainError("INVALID_STATE", "Only MATCHED invoices can be approved");
  await audit(tx, "invoice", invoice.id, "APPROVED", actorUserId, unknown);
  await emitInvoiceApproved(tx, invoice);
  return { status: "APPROVED" as const };
}

/** Reserves the net of each cost center in the budget of the issue month. Any refusal rolls the approval back. */
async function consumeBudget(tx: Tx, invoice: Invoice) {
  const month = invoice.issueDate?.slice(0, 7);
  if (!month) throw new DomainError("INVALID_STATE", "Set the issue date before approving this invoice");
  const netByCostCenter = await loadNetByCostCenter(tx, invoice.id);
  // Ascending id order: two approvals that share budgets cannot deadlock.
  for (const costCenterId of [...netByCostCenter.keys()].sort()) {
    const [{ name }] = await tx.select({ name: costCenters.name }).from(costCenters).where(eq(costCenters.id, costCenterId));
    const loaded = await loadBudgetStateWithin(tx, costCenterId, month);
    if (!loaded) throw new DomainError("INVALID_STATE", `No budget set for ${name} in ${month}`);
    if (loaded.budget.currency !== invoice.currency) {
      throw new DomainError(
        "INVALID_STATE",
        `The budget for ${name} is in ${loaded.budget.currency}, the invoice is in ${invoice.currency}`,
      );
    }
    const amountMinor = netByCostCenter.get(costCenterId)!;
    const result = budgetGuard(loaded.state, costCenterId, month, Money.of(amountMinor, invoice.currency));
    if (result.status === "exceeded") {
      throw new DomainError("BUDGET_EXCEEDED", `Budget exceeded for ${name}: available ${result.availableMinor}`, {
        availableMinor: result.availableMinor,
        costCenterId,
        costCenter: name,
      });
    }
    await tx.insert(budgetReservations).values({ budgetId: loaded.budget.id, invoiceId: invoice.id, amountMinor });
  }
}

async function emitInvoiceApproved(tx: Tx, invoice: Invoice) {
  await tx.insert(integrationEvents).values({
    eventType: "INVOICE_APPROVED",
    payload: { invoiceId: invoice.id, invoiceNumber: invoice.number, ...(await approvedTotals(tx, invoice)) },
  });
}
