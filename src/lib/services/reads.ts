import { sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { invoiceStatus, poStatus, requisitionStatus, rfqStatus } from "@/lib/db/schema";
import { isUuid } from "@/lib/ids";
import { billingNetMinor, invoiceTaxSummary } from "@/domain/invoice-tax";
import { isInvoiceOverdue } from "@/domain/dates";
import { todayIso } from "@/lib/timezone";
import { loadOpenInvoices } from "./payables";
import { ruleCheckFor } from "./invoice-rules-check";
import { newestEInvoiceCheck } from "./einvoice-check-read";
import { BILLING_NET, DomainError, CREDIT_SIGN } from "./p2p/shared";

export const DEFAULT_LIMIT = 50;
export const MAX_REFERENCE = 100;
export const MAX_LIMIT = 100;

export interface ListQuery {
  status?: string;
  costCenterId?: string;
  supplierId?: string;
  reference?: string;
  limit: number;
  offset: number;
}

function bad(message: string): never {
  throw new DomainError("VALIDATION", message);
}

function readInt(params: URLSearchParams, name: string, fallback: number, min: number, max: number): number {
  const raw = params.get(name);
  if (raw === null) return fallback;
  const n = Number(raw);
  if (!/^\d+$/.test(raw) || n < min || n > max) bad(`${name} must be an integer between ${min} and ${max}`);
  return n;
}

function readEnum(params: URLSearchParams, name: string, allowed: readonly string[]): string | undefined {
  const raw = params.get(name);
  if (raw === null) return undefined;
  if (!allowed.includes(raw)) bad(`${name} must be one of ${allowed.join(", ")}`);
  return raw;
}

function readUuid(params: URLSearchParams, name: string): string | undefined {
  const raw = params.get(name);
  if (raw === null) return undefined;
  if (!isUuid(raw)) bad(`${name} must be a UUID`);
  return raw;
}

function readReference(params: URLSearchParams): string | undefined {
  const raw = params.get("reference");
  if (raw === null) return undefined;
  if (!raw.trim() || raw.length > MAX_REFERENCE) bad(`reference must be 1 to ${MAX_REFERENCE} characters`);
  return raw;
}

export function parseListQuery(
  url: string,
  kind: "requisition" | "purchase_order" | "invoice" | "rfq",
): ListQuery {
  const params = new URL(url).searchParams;
  const statuses = {
    requisition: requisitionStatus.enumValues,
    purchase_order: poStatus.enumValues,
    invoice: invoiceStatus.enumValues,
    rfq: rfqStatus.enumValues,
  }[kind];
  return {
    status: readEnum(params, "status", statuses),
    costCenterId: kind === "requisition" ? readUuid(params, "costCenterId") : undefined,
    supplierId: kind === "purchase_order" ? readUuid(params, "supplierId") : undefined,
    reference: kind === "requisition" ? readReference(params) : undefined,
    limit: readInt(params, "limit", DEFAULT_LIMIT, 1, MAX_LIMIT),
    offset: readInt(params, "offset", 0, 0, 1_000_000),
  };
}

export function assertUuid(id: string): void {
  if (!isUuid(id)) bad("id must be a UUID");
}

const eq = (column: string, value: string | undefined) =>
  value === undefined ? sql`` : sql` AND ${sql.raw(column)} = ${value}`;

type Row = Record<string, unknown>;
const num = (v: unknown) => Number(v);

export async function listRequisitions(q: ListQuery) {
  const rows = (
    await db.execute(sql`
      SELECT r.id, r.status, r.currency, r.created_at, r.supplier_id, r.cost_center_id, r.requester_id, r.client_reference,
             s.name AS supplier, cc.name AS cost_center,
             COALESCE(SUM(rl.quantity * rl.unit_price_minor), 0) AS total_minor
      FROM requisitions r
      LEFT JOIN suppliers s ON s.id = r.supplier_id
      LEFT JOIN cost_centers cc ON cc.id = r.cost_center_id
      LEFT JOIN requisition_lines rl ON rl.requisition_id = r.id
      WHERE TRUE${eq("r.status::text", q.status)}${eq("r.cost_center_id::text", q.costCenterId)}${eq("r.client_reference", q.reference)}
      GROUP BY r.id, s.name, cc.name
      ORDER BY r.created_at DESC, r.id
      LIMIT ${q.limit} OFFSET ${q.offset}
    `)
  ).rows as Row[];
  return rows.map((r) => ({
    id: r.id,
    status: r.status,
    currency: r.currency,
    createdAt: r.created_at,
    supplierId: r.supplier_id,
    supplier: r.supplier,
    costCenterId: r.cost_center_id,
    costCenter: r.cost_center,
    requesterId: r.requester_id,
    clientReference: r.client_reference,
    totalMinor: num(r.total_minor),
  }));
}

export async function getRequisition(id: string) {
  const [h] = (
    await db.execute(sql`
      SELECT r.id, r.status, r.currency, r.created_at, r.requester_id, r.supplier_id, r.cost_center_id,
             s.name AS supplier, c.name AS cost_center, u.name AS requester
      FROM requisitions r
      JOIN suppliers s ON s.id = r.supplier_id
      JOIN cost_centers c ON c.id = r.cost_center_id
      JOIN users u ON u.id = r.requester_id
      WHERE r.id = ${id}`)
  ).rows as Row[];
  if (!h) throw new DomainError("NOT_FOUND", "Requisition not found");
  const lines = (
    await db.execute(sql`
      SELECT id, description, kind, quantity, unit_price_minor, category_id FROM requisition_lines
      WHERE requisition_id = ${id} ORDER BY description, id`)
  ).rows as Row[];
  const approvals = (
    await db.execute(sql`
      SELECT a.id, a.sequence, a.approver_role, a.decision, a.comment, a.decided_at, a.superseded_at, u.name AS decider
      FROM approvals a LEFT JOIN users u ON u.id = a.decided_by_user_id
      WHERE a.requisition_id = ${id} ORDER BY a.superseded_at NULLS LAST, a.sequence`)
  ).rows as Row[];
  const [po] = (
    await db.execute(sql`
      SELECT id FROM purchase_orders WHERE requisition_id = ${id} AND status <> 'CANCELLED' LIMIT 1`)
  ).rows as Row[];
  const mapped = lines.map((l) => ({
    id: l.id,
    description: l.description,
    kind: l.kind,
    quantity: num(l.quantity),
    unitPriceMinor: num(l.unit_price_minor),
    categoryId: l.category_id ?? null,
  }));
  return {
    id: h.id,
    status: h.status,
    currency: h.currency,
    createdAt: h.created_at,
    requesterId: h.requester_id,
    requester: h.requester,
    supplierId: h.supplier_id,
    supplier: h.supplier,
    costCenterId: h.cost_center_id,
    costCenter: h.cost_center,
    totalMinor: mapped.reduce((sum, l) => sum + l.quantity * l.unitPriceMinor, 0),
    lines: mapped,
    approvals: approvals.map((a) => ({
      id: a.id,
      sequence: num(a.sequence),
      approverRole: a.approver_role,
      decision: a.decision,
      comment: a.comment,
      decidedAt: a.decided_at,
      decidedBy: a.decider,
      supersededAt: a.superseded_at ?? null,
    })),
    purchaseOrderId: po?.id ?? null,
  };
}

export async function listPurchaseOrders(q: ListQuery) {
  const rows = (
    await db.execute(sql`
      SELECT po.id, po.status, po.currency, po.created_at, po.supplier_id, po.cost_center_id, po.requisition_id,
             s.name AS supplier, cc.name AS cost_center,
             COALESCE(SUM(pl.quantity_ordered * pl.unit_price_minor), 0) AS total_minor
      FROM purchase_orders po
      LEFT JOIN suppliers s ON s.id = po.supplier_id
      LEFT JOIN cost_centers cc ON cc.id = po.cost_center_id
      LEFT JOIN po_lines pl ON pl.purchase_order_id = po.id
      WHERE TRUE${eq("po.status::text", q.status)}${eq("po.supplier_id::text", q.supplierId)}
      GROUP BY po.id, s.name, cc.name
      ORDER BY po.created_at DESC, po.id
      LIMIT ${q.limit} OFFSET ${q.offset}
    `)
  ).rows as Row[];
  return rows.map((r) => ({
    id: r.id,
    status: r.status,
    currency: r.currency,
    createdAt: r.created_at,
    supplierId: r.supplier_id,
    supplier: r.supplier,
    costCenterId: r.cost_center_id,
    costCenter: r.cost_center,
    requisitionId: r.requisition_id,
    totalMinor: num(r.total_minor),
  }));
}

/** Columns invoiced_qty and invoiced_amount of one order line, net of APPROVED credit notes. Needs
 *  po_lines as pl in scope. The amount is for service lines, billed as everywhere else; 0 on goods.
 *  A service credit lowers the amount only: its quantity of 1 is not a unit that comes back. */
export const INVOICED_PER_PO_LINE = sql`
  COALESCE((SELECT SUM(${CREDIT_SIGN} * il.quantity) FILTER (WHERE pl.kind <> 'SERVICE' OR i.kind <> 'CREDIT_NOTE')
    FROM invoice_lines il JOIN invoices i ON i.id = il.invoice_id WHERE il.po_line_id = pl.id), 0) AS invoiced_qty,
  COALESCE((SELECT SUM(${CREDIT_SIGN} * ${BILLING_NET}) FILTER (WHERE pl.kind = 'SERVICE') FROM invoice_lines il
    JOIN invoices i ON i.id = il.invoice_id WHERE il.po_line_id = pl.id), 0) AS invoiced_amount`;

export async function getPurchaseOrder(id: string) {
  const [h] = (
    await db.execute(sql`
      SELECT po.id, po.status, po.currency, po.created_at, po.requisition_id, po.supplier_id, po.cost_center_id,
             s.name AS supplier, c.name AS cost_center
      FROM purchase_orders po
      JOIN suppliers s ON s.id = po.supplier_id
      JOIN cost_centers c ON c.id = po.cost_center_id
      WHERE po.id = ${id}`)
  ).rows as Row[];
  if (!h) throw new DomainError("NOT_FOUND", "Purchase order not found");
  const lines = (
    await db.execute(sql`
      SELECT pl.id, pl.description, pl.kind, pl.quantity_ordered, pl.unit_price_minor, pl.category_id,
        COALESCE((SELECT SUM(rl.quantity_received) FROM receipt_lines rl WHERE rl.po_line_id = pl.id), 0) AS received,
        (SELECT COUNT(*) FROM receipt_lines rl WHERE rl.po_line_id = pl.id) AS accepted_count,
        ${INVOICED_PER_PO_LINE}
      FROM po_lines pl WHERE pl.purchase_order_id = ${id} ORDER BY pl.description, pl.id`)
  ).rows as Row[];
  const mapped = lines.map((l) => ({
    id: l.id,
    description: l.description,
    kind: l.kind,
    quantityOrdered: num(l.quantity_ordered),
    unitPriceMinor: num(l.unit_price_minor),
    quantityReceived: num(l.received),
    acceptanceCount: num(l.accepted_count),
    quantityInvoiced: num(l.invoiced_qty),
    amountInvoicedMinor: num(l.invoiced_amount),
    categoryId: l.category_id ?? null,
  }));
  return {
    id: h.id,
    status: h.status,
    currency: h.currency,
    createdAt: h.created_at,
    requisitionId: h.requisition_id,
    supplierId: h.supplier_id,
    supplier: h.supplier,
    costCenterId: h.cost_center_id,
    costCenter: h.cost_center,
    totalMinor: mapped.reduce((sum, l) => sum + l.quantityOrdered * l.unitPriceMinor, 0),
    lines: mapped,
  };
}

export { BILLING_NET };

const PAYMENT_COLUMNS = sql`i.issue_date::text AS issue_date, i.due_date::text AS due_date,
             i.payment_terms_days, i.payment_status::text AS payment_status, i.paid_on::text AS paid_on`;

function paymentFields(r: Row, today: string) {
  const dueDate = (r.due_date as string | null) ?? null;
  return {
    issueDate: (r.issue_date as string | null) ?? null,
    dueDate,
    paymentTermsDays: r.payment_terms_days === null ? null : num(r.payment_terms_days),
    // The column says UNPAID on a credit note because it may say nothing else; there is nothing to pay.
    paymentStatus: r.kind === "CREDIT_NOTE" ? null : (r.payment_status as string),
    paidOn: (r.paid_on as string | null) ?? null,
    overdue: isInvoiceOverdue({ status: r.status as string, paymentStatus: r.payment_status as string, dueDate }, today),
  };
}

export async function listInvoices(q: ListQuery, today: string = todayIso()) {
  const rows = (
    await db.execute(sql`
      SELECT i.id, i.number, i.status, i.created_at, i.supplier_id, i.purchase_order_id, i.currency,
             i.kind::text AS kind, i.credited_invoice_id, ci.number AS credited_number,
             i.stated_tax_minor, s.name AS supplier, ${PAYMENT_COLUMNS},
             COALESCE(SUM(${BILLING_NET}), 0) AS total_minor
      FROM invoices i
      LEFT JOIN suppliers s ON s.id = i.supplier_id
      LEFT JOIN invoices ci ON ci.id = i.credited_invoice_id
      LEFT JOIN invoice_lines il ON il.invoice_id = i.id
      LEFT JOIN po_lines pl ON pl.id = il.po_line_id
      WHERE TRUE${eq("i.status::text", q.status)}
      GROUP BY i.id, s.name, ci.number
      ORDER BY i.created_at DESC, i.id
      LIMIT ${q.limit} OFFSET ${q.offset}
    `)
  ).rows as Row[];
  const taxLines = rows.length
    ? ((
        await db.execute(sql`
          SELECT il.invoice_id, il.quantity, il.unit_price_minor, il.amount_minor, il.tax_rate_bps, pl.kind
          FROM invoice_lines il LEFT JOIN po_lines pl ON pl.id = il.po_line_id
          WHERE il.invoice_id IN (${sql.join(rows.map((r) => sql`${r.id}::uuid`), sql`, `)})`)
      ).rows as Row[])
    : [];
  return rows.map((r) => {
    const stated = r.stated_tax_minor === null ? null : num(r.stated_tax_minor);
    const tax = invoiceTaxSummary(
      taxLines.filter((l) => l.invoice_id === r.id).map(taxableLine),
      r.currency as string,
      stated,
    );
    return {
      id: r.id,
      number: r.number,
      kind: r.kind as string,
      creditedInvoiceId: r.credited_invoice_id as string | null,
      creditedInvoiceNumber: r.credited_number as string | null,
      status: r.status,
      currency: r.currency,
      createdAt: r.created_at,
      supplierId: r.supplier_id,
      supplier: r.supplier,
      purchaseOrderId: r.purchase_order_id,
      totalMinor: num(r.total_minor),
      taxMinor: tax.taxMinor,
      grossMinor: tax.grossMinor,
      statedTaxMinor: stated,
      taxDifferenceMinor: tax.differenceMinor,
      ...paymentFields(r, today),
    };
  });
}

/** Net of the APPROVED credit notes of one invoice. */
async function approvedCreditsMinor(invoiceId: string) {
  const { rows } = await db.execute(sql`
    SELECT COALESCE(SUM(${BILLING_NET}), 0)::bigint AS total
    FROM invoices i
    JOIN invoice_lines il ON il.invoice_id = i.id
    LEFT JOIN po_lines pl ON pl.id = il.po_line_id
    WHERE i.credited_invoice_id = ${invoiceId} AND i.status = 'APPROVED'`);
  return num((rows[0] as Row).total);
}

function taxableLine(l: Row) {
  const quantity = num(l.quantity);
  const unitPriceMinor = num(l.unit_price_minor);
  const amountMinor = l.amount_minor === null ? null : num(l.amount_minor);
  return {
    quantity,
    unitPriceMinor,
    amountMinor: billingNetMinor({ kind: l.kind as string | null, quantity, unitPriceMinor, amountMinor }),
    taxRateBps: l.tax_rate_bps === null ? null : num(l.tax_rate_bps),
  };
}

/** The amount the aging report and the payment export use, from the same loader and the same domain rule.
 *  A PAID invoice owes nothing: it gives 0, also when the tax is unknown. */
async function openGross(id: string, kind: string, paymentStatus: string) {
  if (kind !== "INVOICE") return { openGrossMinor: null, openTaxKnown: null };
  const [item] = (await loadOpenInvoices(db, { invoiceIds: [id], anyState: true })).items;
  return { openGrossMinor: paymentStatus === "PAID" ? 0 : item.taxKnown ? item.openMinor : null, openTaxKnown: item.taxKnown };
}

const person = (id: unknown, name: unknown) => (id === null || id === undefined ? null : { id: id as string, name: name as string });

export async function getInvoice(id: string, today: string = todayIso()) {
  const [h] = (
    await db.execute(sql`
      SELECT i.id, i.number, i.status, i.exceptions, i.created_at, i.purchase_order_id, i.supplier_id,
             i.stated_tax_minor, i.currency, s.name AS supplier, ${PAYMENT_COLUMNS},
             i.kind::text AS kind, i.credited_invoice_id, ci.number AS credited_number,
             i.created_by_user_id, cu.name AS created_by, i.approved_by_user_id, au.name AS approved_by,
             i.closed_at, i.closed_by_user_id, xu.name AS closed_by, i.close_reason
      FROM invoices i
      JOIN suppliers s ON s.id = i.supplier_id
      LEFT JOIN invoices ci ON ci.id = i.credited_invoice_id
      LEFT JOIN users cu ON cu.id = i.created_by_user_id
      LEFT JOIN users au ON au.id = i.approved_by_user_id
      LEFT JOIN users xu ON xu.id = i.closed_by_user_id
      WHERE i.id = ${id}`)
  ).rows as Row[];
  if (!h) throw new DomainError("NOT_FOUND", "Invoice not found");
  const lines = (
    await db.execute(sql`
      SELECT il.id, il.po_line_id, COALESCE(il.description, pl.description) AS description, pl.kind,
             il.cost_center_id, cc.name AS cost_center, il.quantity, il.unit_price_minor, il.amount_minor, il.tax_rate_bps,
             il.tax_category
      FROM invoice_lines il
      LEFT JOIN po_lines pl ON pl.id = il.po_line_id
      LEFT JOIN cost_centers cc ON cc.id = il.cost_center_id
      WHERE il.invoice_id = ${id} ORDER BY COALESCE(il.description, pl.description), il.id`)
  ).rows as Row[];
  const approvalSteps = (
    await db.execute(sql`
      SELECT a.sequence, a.approver_role, a.decided_by_user_id, u.name AS decided_by, a.decided_at
      FROM invoice_approvals a LEFT JOIN users u ON u.id = a.decided_by_user_id
      WHERE a.invoice_id = ${id} ORDER BY a.sequence`)
  ).rows as Row[];
  const stated = h.stated_tax_minor === null ? null : num(h.stated_tax_minor);
  const tax = invoiceTaxSummary(lines.map(taxableLine), h.currency as string, stated);
  const mapped = lines.map((l, i) => {
    const { quantity, unitPriceMinor, amountMinor: billedMinor, taxRateBps } = taxableLine(l);
    return {
      id: l.id as string,
      poLineId: l.po_line_id as string | null,
      description: l.description as string | null,
      kind: l.kind as string | null,
      costCenterId: l.cost_center_id as string | null,
      costCenter: l.cost_center as string | null,
      quantity,
      unitPriceMinor,
      amountMinor: l.amount_minor === null ? null : num(l.amount_minor),
      lineTotalMinor: billedMinor,
      taxRateBps: taxRateBps ?? null,
      taxCategory: (l.tax_category as string | null) ?? null,
      lineTaxMinor: tax.lineTaxMinor[i],
    };
  });
  const totalMinor = mapped.reduce((sum, l) => sum + l.lineTotalMinor, 0);
  const creditedMinor = h.kind === "CREDIT_NOTE" ? null : await approvedCreditsMinor(id);
  const paid = h.payment_status === "PAID";
  const ruleCheck = await ruleCheckFor(
    db,
    {
      kind: h.kind as string,
      status: h.status as string,
      number: h.number as string,
      issueDate: (h.issue_date as string | null) ?? null,
      dueDate: (h.due_date as string | null) ?? null,
      currency: h.currency as string,
      statedTaxMinor: stated,
    },
    lines.map((l) => ({ description: l.description as string | null, ...taxableLine(l) })),
    today,
  );
  return {
    id: h.id as string,
    number: h.number as string,
    kind: h.kind as string,
    creditedInvoiceId: h.credited_invoice_id as string | null,
    creditedInvoiceNumber: h.credited_number as string | null,
    creditedMinor,
    openMinor: creditedMinor === null ? null : paid ? 0 : totalMinor - creditedMinor,
    openNetMinor: creditedMinor === null ? null : paid ? 0 : totalMinor - creditedMinor,
    ...(await openGross(id, h.kind as string, h.payment_status as string)),
    status: h.status as string,
    currency: h.currency as string,
    createdAt: h.created_at,
    supplierId: h.supplier_id as string,
    supplier: h.supplier as string,
    purchaseOrderId: h.purchase_order_id as string | null,
    totalMinor,
    taxMinor: tax.taxMinor,
    grossMinor: tax.grossMinor,
    statedTaxMinor: stated,
    taxDifferenceMinor: tax.differenceMinor,
    enteredBy: person(h.created_by_user_id, h.created_by),
    approvedBy: person(h.approved_by_user_id, h.approved_by),
    closedAt: h.closed_at as string | Date | null,
    closedBy: person(h.closed_by_user_id, h.closed_by),
    closeReason: h.close_reason as string | null,
    ...paymentFields(h, today),
    exceptions: h.exceptions,
    ruleCheck,
    einvoiceCheck: await newestEInvoiceCheck(id),
    lines: mapped,
    approvalSteps: approvalSteps.map((a) => ({
      sequence: num(a.sequence),
      role: a.approver_role as string,
      decidedBy: a.decided_by as string | null,
      decidedById: a.decided_by_user_id as string | null,
      decidedAt: a.decided_at as string | Date | null,
    })),
  };
}
