import { and, asc, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import {
  budgetReservations,
  costCenters,
  integrationEvents,
  invoiceApprovals,
  invoiceLines,
  invoices,
  poLines,
  purchaseOrders,
  receiptLines,
  suppliers,
  users,
} from "@/lib/db/schema";
import { matchInvoice, type MatchException } from "@/domain/matching";
import { billingNetMinor, invoiceTaxSummary } from "@/domain/invoice-tax";
import { guard as budgetGuard } from "@/domain/budget";
import { MAX_MINOR_AMOUNT, Money } from "@/domain/money";
import { resolvePaymentTerms, type PaymentTerms } from "@/domain/dates";
import { isUuid } from "@/lib/ids";
import { currentTokenAttribution } from "@/lib/services/actor-context";
import { assertFinanceOrAdmin } from "./invoice-payment";
import { loadApprovalChain } from "./approval-chain";
import { loadBudgetStateWithin } from "./purchase-orders";
import { assertSession, audit, BILLING_NET, DomainError, pgErrorCode, type Tx } from "./shared";

export interface CreateInvoiceInput {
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
  }[];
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
  const { description } = line;
  if (description !== undefined && description !== null) {
    if (typeof description !== "string" || description.trim().length < 1 || description.trim().length > 500) {
      throw new DomainError("VALIDATION", `line ${i}: description must be 1 to 500 characters`);
    }
  }
}

/** The net total and the upper-case currency of an invoice that has no purchase order. */
function validateWithoutOrder(input: CreateInvoiceInput): { currency: string; netMinor: number } {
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
  const number = input.number?.trim();
  if (!number) throw new DomainError("VALIDATION", "number is required");
  if (!Array.isArray(input.lines) || input.lines.length === 0) {
    throw new DomainError("VALIDATION", "at least one invoice line is required");
  }
  input.lines.forEach((line, i) => validateInvoiceLine(line, i));
  if (input.purchaseOrderId && input.lines.some((l) => l.costCenterId != null)) {
    throw new DomainError("VALIDATION", "costCenterId is only allowed on an invoice without a purchase order");
  }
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

interface InvoiceHeader {
  supplierId: string;
  purchaseOrderId: string | null;
  currency: string;
  number: string;
  status: "PENDING" | "MATCHED";
  statedTaxMinor: number | null;
}

async function insertInvoiceWithLines(
  tx: Tx,
  header: InvoiceHeader,
  lines: InvoiceInputLine[],
  terms: PaymentTerms,
  actorUserId: string,
) {
  try {
    const [invoice] = await tx
      .insert(invoices)
      .values({ ...header, ...terms })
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
      })),
    );
    await audit(tx, "invoice", invoice.id, "CREATED", actorUserId, { number: header.number });
    return invoice;
  } catch (error) {
    if (pgErrorCode(error) === "23505") {
      throw new DomainError("INVALID_STATE", "Invoice number already exists for this supplier");
    }
    throw error;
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

async function assertActiveCostCenters(tx: Tx, lines: InvoiceInputLine[]) {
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
  const number = validateInvoiceInput(input);
  const withoutOrder = input.purchaseOrderId ? null : validateWithoutOrder(input);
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
    if (withoutOrder) return createWithoutOrder(tx, input, withoutOrder, number, terms.terms, actorUserId);
    const order = { ...input, purchaseOrderId: input.purchaseOrderId! };
    return createFromOrder(tx, order, number, terms.terms, actorUserId);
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

/** Conditional on the status: an approve that committed while this match waited for a lock stays. */
async function writeMatchResult(tx: Tx, invoiceId: string, status: "MATCHED" | "EXCEPTION", exceptions: MatchException[]) {
  const written = await tx
    .update(invoices)
    .set({ status, exceptions })
    .where(and(eq(invoices.id, invoiceId), ne(invoices.status, "APPROVED")))
    .returning({ id: invoices.id });
  if (written.length === 0) throw new DomainError("INVALID_STATE", "Approved invoice cannot be re-matched");
}

export async function matchInvoiceById(invoiceId: string, actorUserId: string) {
  return db.transaction(async (tx) => {
    const [invoice] = await tx.select().from(invoices).where(eq(invoices.id, invoiceId));
    if (!invoice) throw new DomainError("NOT_FOUND", "Invoice not found");
    const { purchaseOrderId } = invoice;
    if (!purchaseOrderId) {
      throw new DomainError("INVALID_STATE", "An invoice without a purchase order has nothing to match");
    }
    if (invoice.status === "APPROVED") {
      throw new DomainError("INVALID_STATE", "Approved invoice cannot be re-matched");
    }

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

    const status = result.status === "MATCHED" ? "MATCHED" : "EXCEPTION";
    await writeMatchResult(tx, invoiceId, status, result.exceptions);
    await audit(tx, "invoice", invoiceId, status, actorUserId, { exceptions: result.exceptions });
    if (status === "EXCEPTION") await notifyInvoiceException(tx, invoice, result.exceptions);
    return { status, exceptions: result.exceptions as MatchException[] };
  });
}

type Invoice = typeof invoices.$inferSelect;

export async function approveInvoice(invoiceId: string, actorUserId: string) {
  assertSession("Invoices can only be approved in a signed-in session, not with an API token");
  return db.transaction(async (tx) => {
    // Row lock: concurrent approvers of one invoice take turns. Budget rows are locked after it.
    const [invoice] = await tx.select().from(invoices).where(eq(invoices.id, invoiceId)).for("update");
    // An invoice without an order is gated by the role of its current step instead.
    if (!invoice || invoice.purchaseOrderId) await assertFinanceOrAdmin(tx, actorUserId);
    if (!invoice) throw new DomainError("NOT_FOUND", "Invoice not found");
    if (!invoice.purchaseOrderId) return approveStep(tx, invoice, actorUserId);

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
    await emitInvoiceApproved(tx, invoice);
    return { status: "APPROVED" as const };
  });
}

async function approveStep(tx: Tx, invoice: Invoice, actorUserId: string) {
  if (invoice.status !== "MATCHED") {
    throw new DomainError("INVALID_STATE", "Only MATCHED invoices can be approved");
  }
  const open = await tx
    .select()
    .from(invoiceApprovals)
    .where(and(eq(invoiceApprovals.invoiceId, invoice.id), isNull(invoiceApprovals.decidedAt)))
    .orderBy(asc(invoiceApprovals.sequence));
  const [step] = open;
  if (!step) throw new DomainError("INVALID_STATE", "No approval step is waiting");
  const [actor] = await tx.select({ role: users.role }).from(users).where(eq(users.id, actorUserId));
  if (!actor || (actor.role !== step.approverRole && actor.role !== "ADMIN")) {
    throw new DomainError("FORBIDDEN", `Requires ${step.approverRole} or ADMIN role`);
  }
  const stamped = await tx
    .update(invoiceApprovals)
    .set({ decidedByUserId: actorUserId, decidedAt: new Date() })
    .where(and(eq(invoiceApprovals.id, step.id), isNull(invoiceApprovals.decidedAt)))
    .returning({ id: invoiceApprovals.id });
  if (stamped.length === 0) throw new DomainError("INVALID_STATE", "This approval step is already decided");
  await audit(tx, "invoice", invoice.id, "APPROVAL_STEP_APPROVED", actorUserId, {
    sequence: step.sequence,
    approverRole: step.approverRole,
  });
  if (open.length > 1) return { status: "MATCHED" as const, pendingSteps: open.length - 1 };

  await consumeBudget(tx, invoice);
  await tx.update(invoices).set({ status: "APPROVED" }).where(eq(invoices.id, invoice.id));
  await audit(tx, "invoice", invoice.id, "APPROVED", actorUserId);
  await emitInvoiceApproved(tx, invoice);
  return { status: "APPROVED" as const };
}

/** Reserves the net of each cost center in the budget of the issue month. Any refusal rolls the approval back. */
async function consumeBudget(tx: Tx, invoice: Invoice) {
  const month = invoice.issueDate?.slice(0, 7);
  if (!month) throw new DomainError("INVALID_STATE", "Set the issue date before approving this invoice");
  const lines = await tx.select().from(invoiceLines).where(eq(invoiceLines.invoiceId, invoice.id));
  const netByCostCenter = new Map<string, number>();
  for (const line of lines) {
    const id = line.costCenterId!;
    netByCostCenter.set(id, (netByCostCenter.get(id) ?? 0) + billingNetMinor({ ...line, kind: null }));
  }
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
  const [invSupplier] = await tx.select().from(suppliers).where(eq(suppliers.id, invoice.supplierId));
  const totalMinor = await invoiceTotalMinor(tx, invoice.id);
  const taxMinor = await invoiceTaxMinor(tx, invoice.id, invoice.currency);
  await tx.insert(integrationEvents).values({
    eventType: "INVOICE_APPROVED",
    payload: {
      invoiceId: invoice.id,
      invoiceNumber: invoice.number,
      supplier: invSupplier?.name ?? "",
      supplierId: invoice.supplierId,
      currency: invoice.currency,
      totalMinor,
      taxMinor,
      grossMinor: taxMinor === null ? null : totalMinor + taxMinor,
      purchaseOrderId: invoice.purchaseOrderId,
    },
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
    rows.map((r) => ({ ...r, amountMinor: billingNetMinor(r) })),
    currency,
    null,
  );
  return taxMinor;
}

async function invoiceTotalMinor(tx: Tx, invoiceId: string) {
  const { rows } = await tx.execute(sql`
    SELECT COALESCE(SUM(${BILLING_NET}), 0)::bigint AS total
    FROM invoice_lines il LEFT JOIN po_lines pl ON pl.id = il.po_line_id
    WHERE il.invoice_id = ${invoiceId}`);
  const { total } = rows[0] as { total: string };
  const totalMinor = Number(total);
  if (!Number.isSafeInteger(totalMinor)) {
    throw new DomainError("INVALID_STATE", `Invoice total ${total} exceeds safe integer range`);
  }
  return totalMinor;
}
