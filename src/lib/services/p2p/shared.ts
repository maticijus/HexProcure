import { eq, sql, type SQL } from "drizzle-orm";
import type { db } from "@/lib/db";
import { MAX_TOTAL_MINOR, totalWithinLimit } from "@/domain/sourcing";
import { auditEvents, budgetReservations, budgets, invoiceLines, invoices, poLines } from "@/lib/db/schema";
import { billingNetMinor, invoiceTaxSummary } from "@/domain/invoice-tax";
import type { CreditLine } from "@/domain/credit-note";
import { currentTokenAttribution } from "@/lib/services/actor-context";

export class DomainError extends Error {
  constructor(
    readonly code:
      | "NOT_FOUND"
      | "INVALID_STATE"
      | "BUDGET_EXCEEDED"
      | "FORBIDDEN"
      | "LLM_UNAVAILABLE"
      | "LICENSE_REQUIRED"
      | "VALIDATION"
      | "UNAUTHENTICATED"
      | "RATE_LIMITED",
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

/** Payment terms, payments and invoice approval are a human sign-off: no API token, not even legacy:full, passes. */
export function assertSession(message: string) {
  if (currentTokenAttribution()) throw new DomainError("FORBIDDEN", message);
}

/** Billing net of one invoice line in SQL: amount_minor counts on SERVICE lines only, everything else
 *  bills at quantity times unit price. Needs invoice_lines as il and po_lines as pl in scope.
 *  The TypeScript side of the same rule is billingNetMinor. */
export const BILLING_NET = sql`CASE WHEN pl.kind = 'SERVICE'
  THEN COALESCE(il.amount_minor::bigint, il.quantity::bigint * il.unit_price_minor)
  ELSE il.quantity::bigint * il.unit_price_minor END`;

/** The sign of one invoice in every sum over invoices (invoices as i): a REJECTED or VOIDED row counts for
 *  nothing, an APPROVED credit note takes away, any other credit note counts for nothing, so an unapproved
 *  document never frees order capacity. Stored amounts are positive on both kinds. */
export const CREDIT_SIGN = sql`CASE WHEN i.status IN ('REJECTED', 'VOIDED') THEN 0
  WHEN i.kind <> 'CREDIT_NOTE' THEN 1
  WHEN i.status = 'APPROVED' THEN -1 ELSE 0 END`;

/** Roles allowed to turn an approved requisition into a purchase order. */
export const ORDER_ROLES: ReadonlySet<string> = new Set(["MANAGER", "FINANCE", "ADMIN"]);

/** One guard for every path that writes requisition lines: the total must fit the integer column. */
export function assertTotalWithinLimit(lines: readonly { quantity: number; unitPriceMinor: number }[]) {
  if (!totalWithinLimit(lines)) {
    throw new DomainError("VALIDATION", `total must be at most ${MAX_TOTAL_MINOR} minor units`);
  }
}

export type DbOrTx = typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0];

function withToken(payload: Record<string, unknown> | undefined) {
  const token = currentTokenAttribution();
  if (!token || (payload && "token" in payload)) return payload;
  return { ...payload, token };
}

export async function audit(
  tx: DbOrTx,
  entityType: string,
  entityId: string,
  action: string,
  actorUserId?: string | null,
  payload?: Record<string, unknown>,
) {
  await tx.insert(auditEvents).values({
    entityType,
    entityId,
    action,
    actorUserId: actorUserId ?? null,
    payload: withToken(payload),
  });
}

type PgError = { code?: string; constraint?: string };

export function pgError(error: unknown): PgError {
  return (error as { cause?: PgError }).cause ?? (error as PgError);
}

export function pgErrorCode(error: unknown): string | undefined {
  return (error as PgError).code ?? pgError(error).code;
}

type TxCallback = Parameters<typeof db.transaction>[0];
export type Tx = Parameters<TxCallback>[0];

/** Invoice lines with the net each one bills, in the shape the credit note caps compare. */
export async function loadNetLines(tx: Tx, where: SQL | undefined): Promise<(CreditLine & { poKind: "GOODS" | "SERVICE" | null })[]> {
  const rows = await tx
    .select({
      poLineId: invoiceLines.poLineId,
      costCenterId: invoiceLines.costCenterId,
      quantity: invoiceLines.quantity,
      unitPriceMinor: invoiceLines.unitPriceMinor,
      amountMinor: invoiceLines.amountMinor,
      poKind: poLines.kind,
    })
    .from(invoiceLines)
    .innerJoin(invoices, eq(invoiceLines.invoiceId, invoices.id))
    .leftJoin(poLines, eq(invoiceLines.poLineId, poLines.id))
    .where(where);
  return rows.map((r) => ({ ...r, netMinor: billingNetMinor({ ...r, kind: r.poKind }) }));
}

/** The budget rows an invoice without an order consumed, one per cost center. */
export async function loadConsumed(tx: Tx, invoiceId: string) {
  return tx
    .select({
      costCenterId: budgets.costCenterId,
      budgetId: budgetReservations.budgetId,
      amountMinor: budgetReservations.amountMinor,
    })
    .from(budgetReservations)
    .innerJoin(budgets, eq(budgetReservations.budgetId, budgets.id))
    .where(eq(budgetReservations.invoiceId, invoiceId));
}

/** Tax total on the same net basis as invoiceTotalMinor: null as soon as one line has no rate. */
export async function invoiceTaxMinor(tx: Tx, invoiceId: string, currency: string) {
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

export async function invoiceTotalMinor(tx: Tx, invoiceId: string) {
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

/** A negative reservation on the same budget row, per cost center, in ascending id order. */
export async function returnBudget(tx: Tx, note: { id: string }, creditedInvoiceId: string) {
  const netByCostCenter = await loadNetByCostCenter(tx, note.id);
  const consumed = await loadConsumed(tx, creditedInvoiceId);
  for (const costCenterId of [...netByCostCenter.keys()].sort()) {
    const source = consumed.find((r) => r.costCenterId === costCenterId);
    if (!source) throw new DomainError("INVALID_STATE", "The credited invoice consumed no budget for a cost center of this note");
    await tx
      .insert(budgetReservations)
      .values({ budgetId: source.budgetId, invoiceId: note.id, amountMinor: -netByCostCenter.get(costCenterId)! });
  }
}

/** Net per cost center of an invoice without an order. */
export async function loadNetByCostCenter(tx: Tx, invoiceId: string) {
  const lines = await tx.select().from(invoiceLines).where(eq(invoiceLines.invoiceId, invoiceId));
  const netByCostCenter = new Map<string, number>();
  for (const line of lines) {
    const id = line.costCenterId!;
    netByCostCenter.set(id, (netByCostCenter.get(id) ?? 0) + billingNetMinor({ ...line, kind: null }));
  }
  return netByCostCenter;
}
