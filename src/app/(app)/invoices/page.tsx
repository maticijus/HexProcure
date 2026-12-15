import { sql } from "drizzle-orm";
import Link from "next/link";
import { StatusPill, BTN_SECONDARY, TABLE_HEAD, PageHeader } from "@/components/ui";
import { formatMoney } from "@/lib/format";
import { db } from "@/lib/db";
import { getCurrentUser } from "@/lib/session";
import { t } from "@/lib/i18n";

export const dynamic = "force-dynamic";


export default async function InvoicesPage() {
  await getCurrentUser();
  const rows = (
    await db.execute(sql`
      SELECT i.id, i.number, i.status, po.currency, s.name AS supplier, i.supplier_id,
             COALESCE(SUM(il.quantity * il.unit_price_minor),0) AS total_minor
      FROM invoices i
      JOIN purchase_orders po ON po.id = i.purchase_order_id
      LEFT JOIN suppliers s ON s.id = i.supplier_id
      LEFT JOIN invoice_lines il ON il.invoice_id = i.id
      GROUP BY i.id, s.name, po.currency ORDER BY i.created_at DESC
    `)
  ).rows as { id: string; number: string; status: string; currency: string; supplier: string; supplier_id: string; total_minor: string }[];

  return (
    <div>
      <PageHeader title={t("invoices.page_title")}>
        <Link
          href="/invoices/new"
          className={BTN_SECONDARY}
        >
          {t("invoices.new_invoice_2")}
        </Link>
      </PageHeader>
      <div className="rounded-xl bg-white shadow-sm border border-gray-100 overflow-x-auto">
        <table className="w-full text-[13px]">
          <thead>
            <tr className={TABLE_HEAD}>
              <th className="px-5 py-3">{t("common.number")}</th>
              <th className="px-5 py-3">{t("common.supplier")}</th>
              <th className="px-5 py-3">{t("common.total")}</th>
              <th className="px-5 py-3">{t("common.status")}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} className="border-t border-gray-100 hover:bg-[var(--bg-canvas)]">
                <td className="px-5 py-3 font-medium">
                  <Link href={`/invoices/${r.id}`} className="text-[var(--brand)] hover:underline">{r.number}</Link>
                </td>
                <td className="px-5 py-3">
                  <Link href={`/suppliers/${r.supplier_id}`} className="text-[var(--brand)] hover:underline">{r.supplier ?? "-"}</Link>
                </td>
                <td className="px-5 py-3">{formatMoney(Number(r.total_minor), r.currency)}</td>
                <td className="px-5 py-3">
                  <StatusPill status={r.status} />
                </td>
              </tr>
            ))}
            {rows.length === 0 && (
              <tr><td colSpan={4} className="px-5 py-8 text-center text-gray-400">{t("invoices.no_invoices_yet")}</td></tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
