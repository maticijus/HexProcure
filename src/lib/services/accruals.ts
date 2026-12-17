import { sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { DomainError } from "@/lib/services/p2p";
import { COMMITTED_INVOICE_STATUSES } from "@/lib/services/p2p/invoices";
import { toSafeMinor } from "@/lib/services/analytics";
import { BILLING_NET } from "@/lib/services/reads";
import { CREDIT_SIGN } from "@/lib/services/p2p/shared";
import { summarizeAccruals, type AccrualLine, type AccrualSummary } from "@/domain/accruals";
import { isValidIsoDate } from "@/domain/dates";
import { appTimeZone, todayIso } from "@/lib/timezone";

export type AccrualsGroupBy = "supplier" | "costCenter";

interface LineRow {
  key: string;
  currency: string;
  po_status: AccrualLine["poStatus"];
  kind: AccrualLine["kind"];
  quantity_ordered: number;
  unit_price_minor: number;
  received_qty: string;
  received_rows: string;
  invoiced_qty: string;
  invoiced_amount: string;
}

/** Received-not-invoiced and open commitment per currency, with the grouped rows. Read-only. */
export async function accrualsReport(opts: { groupBy: AccrualsGroupBy; asOf?: string }): Promise<AccrualSummary> {
  if (opts.groupBy !== "supplier" && opts.groupBy !== "costCenter") {
    throw new DomainError("VALIDATION", "groupBy must be supplier or costCenter");
  }
  if (opts.asOf !== undefined && !isValidIsoDate(opts.asOf)) {
    throw new DomainError("VALIDATION", "asOf must be a valid YYYY-MM-DD date");
  }
  const zone = appTimeZone();
  const asOf = opts.asOf ?? todayIso(new Date(), zone);
  const key = opts.groupBy === "supplier" ? sql`s.name` : sql`cc.name`;
  const statuses = sql.join(COMMITTED_INVOICE_STATUSES.map((s) => sql`${s}`), sql`, `);
  const rows = (
    await db.execute(sql`
      SELECT ${key} AS key, po.currency AS currency, po.status AS po_status, pl.kind AS kind,
             pl.quantity_ordered, pl.unit_price_minor,
             COALESCE(r.qty, 0)::text AS received_qty,
             COALESCE(r.n, 0)::text AS received_rows,
             COALESCE(inv.qty, 0)::text AS invoiced_qty,
             COALESCE(inv.amount, 0)::text AS invoiced_amount
      FROM po_lines pl
      JOIN purchase_orders po ON po.id = pl.purchase_order_id
      JOIN suppliers s ON s.id = po.supplier_id
      JOIN cost_centers cc ON cc.id = po.cost_center_id
      LEFT JOIN LATERAL (
        SELECT SUM(rl.quantity_received) AS qty, COUNT(*) AS n
        FROM receipt_lines rl JOIN receipts rc ON rc.id = rl.receipt_id
        WHERE rl.po_line_id = pl.id AND (rc.received_at AT TIME ZONE ${zone})::date <= ${asOf}::date
      ) r ON true
      LEFT JOIN LATERAL (
        SELECT SUM(${CREDIT_SIGN} * il.quantity) AS qty,
               SUM(${CREDIT_SIGN} * ${BILLING_NET}) AS amount
        FROM invoice_lines il JOIN invoices i ON i.id = il.invoice_id
        WHERE il.po_line_id = pl.id AND i.status IN (${statuses})
          AND (i.created_at AT TIME ZONE ${zone})::date <= ${asOf}::date
      ) inv ON true
      WHERE po.status <> 'CANCELLED' AND (po.created_at AT TIME ZONE ${zone})::date <= ${asOf}::date
    `)
  ).rows as unknown as LineRow[];

  return summarizeAccruals(
    rows.map((r) => ({
      key: r.key,
      currency: r.currency,
      poStatus: r.po_status,
      kind: r.kind,
      quantityOrdered: r.quantity_ordered,
      unitPriceMinor: r.unit_price_minor,
      receivedQty: toSafeMinor(r.received_qty),
      invoicedQty: toSafeMinor(r.invoiced_qty),
      invoicedAmountMinor: toSafeMinor(r.invoiced_amount),
      accepted: toSafeMinor(r.received_rows) > 0,
    })),
  );
}
