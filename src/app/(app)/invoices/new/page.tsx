import { sql } from "drizzle-orm";
import { type PoOption } from "@/components/InvoiceForm";
import { notFound } from "next/navigation";
import { NewInvoice } from "./NewInvoice";
import { CreditNoteForm } from "./CreditNoteForm";
import { getInvoice } from "@/lib/services/reads";
import { DomainError } from "@/lib/services/p2p";
import { isUuid } from "@/lib/ids";
import { prefillCreditLines } from "@/lib/invoice-draft";
import { db } from "@/lib/db";
import { getCurrentUser } from "@/lib/session";
import type { PoLineOption } from "@/lib/invoice-draft";
import { t } from "@/lib/i18n";
import { PageHeader } from "@/components/ui";
import type { CreditableInvoice } from "./ImportedCreditNote";
import type { Option } from "./NoOrderForm";

export const dynamic = "force-dynamic";

interface Row {
  id: string; currency: string; supplier_id: string; supplier: string;
  lines: PoLineOption[] | null;
}

/** Only an APPROVED invoice can be credited; anything else is not a page. */
async function creditedInvoice(id: string) {
  if (!isUuid(id)) notFound();
  const invoice = await getInvoice(id).catch((error) => {
    if (error instanceof DomainError && error.code === "NOT_FOUND") notFound();
    throw error;
  });
  if (invoice.kind !== "INVOICE" || invoice.status !== "APPROVED") notFound();
  return invoice;
}

export default async function NewInvoicePage({ searchParams }: { searchParams: Promise<{ creditOf?: string }> }) {
  const { creditOf } = await searchParams;
  const user = await getCurrentUser();
  if (!user) return null;
  if (user.role !== "FINANCE" && user.role !== "ADMIN") {
    return (
      <div>
        <PageHeader title={t("invoices.new_invoice")} />
        <p className="max-w-3xl rounded-xl bg-white p-6 text-[13px] shadow-sm border border-gray-100">{t("invoices.create_needs_finance")}</p>
      </div>
    );
  }
  if (creditOf !== undefined) {
    const credited = await creditedInvoice(creditOf);
    return (
      <div>
        <PageHeader title={t("invoices.new_credit_note")} />
        <div className="max-w-3xl">
          <CreditNoteForm
            creditedInvoiceId={credited.id}
            creditedNumber={credited.number}
            supplierId={credited.supplierId}
            supplier={credited.supplier}
            currency={credited.currency}
            prefill={prefillCreditLines(credited.lines, credited.currency)}
          />
        </div>
      </div>
    );
  }
  const suppliers = (await db.execute(sql`SELECT id, name FROM suppliers WHERE archived_at IS NULL ORDER BY name`)).rows as unknown as Option[];
  const costCenters = (await db.execute(sql`SELECT id, name FROM cost_centers WHERE archived_at IS NULL ORDER BY name`)).rows as unknown as Option[];
  const rows = (await db.execute(sql`
    SELECT po.id, po.currency, po.supplier_id, s.name AS supplier,
      (SELECT json_agg(json_build_object(
          'id', pl.id, 'description', pl.description, 'kind', pl.kind,
          'quantityOrdered', pl.quantity_ordered, 'unitPriceMinor', pl.unit_price_minor) ORDER BY pl.description)
       FROM po_lines pl WHERE pl.purchase_order_id = po.id) AS lines
    FROM purchase_orders po JOIN suppliers s ON s.id = po.supplier_id
    WHERE po.status <> 'CANCELLED'
    ORDER BY po.created_at DESC`)).rows as unknown as Row[];
  const creditable = (await db.execute(sql`
    SELECT i.id, i.number, i.supplier_id AS "supplierId", s.name AS supplier
    FROM invoices i JOIN suppliers s ON s.id = i.supplier_id
    WHERE i.kind = 'INVOICE' AND i.status = 'APPROVED'
    ORDER BY i.created_at DESC
    LIMIT 500`)).rows as unknown as CreditableInvoice[];
  const pos: PoOption[] = rows.map((r) => ({
    id: r.id,
    label: `${r.supplier} (${r.id.slice(0, 8)})`,
    supplierId: r.supplier_id,
    currency: r.currency,
    lines: r.lines ?? [],
  }));
  return (
    <div>
      <PageHeader title={t("invoices.new_invoice")} />
      <div className="max-w-3xl"><NewInvoice pos={pos} suppliers={suppliers} costCenters={costCenters} creditable={creditable} /></div>
    </div>
  );
}
