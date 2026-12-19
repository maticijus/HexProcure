import { and, desc, eq, isNull, ne, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import {
  approvals,
  auditEvents,
  budgetReservations,
  budgets,
  invoices,
  purchaseOrders,
  receiptLines,
  receipts,
  requisitionLines,
  requisitions,
} from "@/lib/db/schema";
import { currentApproval, nextAction, type StatusAccess } from "@/domain/request-status";
import { assertUuid } from "./reads";
import { DomainError } from "./p2p/shared";

async function budgetState(costCenterId: string, totalMinor: number) {
  const yearMonth = new Date().toISOString().slice(0, 7);
  const [budget] = await db
    .select()
    .from(budgets)
    .where(and(eq(budgets.costCenterId, costCenterId), eq(budgets.yearMonth, yearMonth), isNull(budgets.archivedAt)));
  if (!budget) return null;
  const [{ reserved }] = await db
    .select({ reserved: sql<string>`coalesce(sum(${budgetReservations.amountMinor}), 0)::text` })
    .from(budgetReservations)
    .where(eq(budgetReservations.budgetId, budget.id));
  const reservedMinor = Number(reserved);
  const remainingMinor = budget.budgetedMinor - reservedMinor;
  return {
    yearMonth,
    currency: budget.currency,
    budgetedMinor: budget.budgetedMinor,
    reservedMinor,
    remainingMinor,
    fitsRequisition: remainingMinor >= totalMinor,
  };
}

async function purchaseOrderFacts(requisitionId: string) {
  const [po] = await db
    .select({ id: purchaseOrders.id, status: purchaseOrders.status })
    .from(purchaseOrders)
    .where(and(eq(purchaseOrders.requisitionId, requisitionId), ne(purchaseOrders.status, "CANCELLED")));
  if (!po) return { purchaseOrder: null, receiptRows: [], invoiceRows: [] };
  const receiptRows = await db
    .select({
      id: receipts.id,
      receivedAt: receipts.receivedAt,
      quantityReceived: sql<number>`coalesce(sum(${receiptLines.quantityReceived}), 0)::int`,
    })
    .from(receipts)
    .leftJoin(receiptLines, eq(receiptLines.receiptId, receipts.id))
    .where(eq(receipts.purchaseOrderId, po.id))
    .groupBy(receipts.id)
    .orderBy(receipts.receivedAt);
  const invoiceRows = await db
    .select({ id: invoices.id, number: invoices.number, status: invoices.status, exceptions: invoices.exceptions })
    .from(invoices)
    .where(eq(invoices.purchaseOrderId, po.id))
    .orderBy(invoices.createdAt);
  return { purchaseOrder: po, receiptRows, invoiceRows };
}

/** One answer to "what is blocking this request": status, who must approve and since when,
 *  budget, the linked purchase order, receipts and invoices, and the single next action. */
export async function getRequestStatus(requisitionId: string, access: StatusAccess) {
  assertUuid(requisitionId);
  const [req] = await db.select().from(requisitions).where(eq(requisitions.id, requisitionId));
  if (!req) throw new DomainError("NOT_FOUND", "Requisition not found");
  const lines = await db.select().from(requisitionLines).where(eq(requisitionLines.requisitionId, req.id));
  const totalMinor = lines.reduce((sum, l) => sum + l.quantity * l.unitPriceMinor, 0);
  const steps = await db.select().from(approvals).where(and(eq(approvals.requisitionId, req.id), isNull(approvals.supersededAt)));
  const [submitted] = await db
    .select({ at: auditEvents.createdAt })
    .from(auditEvents)
    .where(and(eq(auditEvents.entityId, req.id), eq(auditEvents.action, "SUBMITTED")))
    .orderBy(desc(auditEvents.createdAt))
    .limit(1);
  const { purchaseOrder, receiptRows, invoiceRows } = await purchaseOrderFacts(req.id);
  const pending = req.status === "SUBMITTED" ? currentApproval(steps, submitted?.at ?? req.createdAt) : null;

  const budget = await budgetState(req.costCenterId, totalMinor);
  const open = req.status === "DRAFT" || req.status === "SUBMITTED" || req.status === "APPROVED";
  const hidden = "not_permitted" as const;

  return {
    requisitionId: req.id,
    status: req.status,
    currency: req.currency,
    totalMinor,
    nextAction: nextAction({
      requisitionStatus: req.status,
      purchaseOrder: purchaseOrder && purchaseOrder.status !== "CANCELLED" ? { status: purchaseOrder.status } : null,
      invoiceStatuses: invoiceRows.map((i) => i.status),
    }),
    pendingApproval: pending,
    budget: access.budgetAmounts ? budget : { budgetBlocked: open && !budget?.fitsRequisition },
    purchaseOrder: access.purchaseOrders ? purchaseOrder : hidden,
    receipts: access.purchaseOrders ? receiptRows : hidden,
    invoices: !access.invoices ? hidden : invoiceRows.map((i) => ({ id: i.id, number: i.number, status: i.status, exceptionCount: i.exceptions.length })),
  };
}
