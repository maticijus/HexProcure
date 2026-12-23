import { sql } from "drizzle-orm";
import Link from "next/link";
import { StatusPill, KindPill, BTN_SECONDARY, TABLE_HEAD, PageHeader } from "@/components/ui";
import { formatDate, formatMoney } from "@/lib/format";
import { isInvoiceOverdue } from "@/domain/dates";
import { db } from "@/lib/db";
import { BILLING_NET } from "@/lib/services/reads";
import { todayIso } from "@/lib/timezone";
import { getCurrentUser } from "@/lib/session";
import { t } from "@/lib/i18n";
import { resolveLocale } from "@/lib/i18n/request";

export const dynamic = "force-dynamic";


export default async function InvoicesPage() {
  await resolveLocale();
  const user = await getCurrentUser();
  const rows = (
    await db.execute(sql`
      SELECT i.id, i.number, i.kind::text AS kind, i.status, i.currency, s.name AS supplier, i.supplier_id,
             i.due_date::text AS due_date, i.payment_status::text AS payment_status,
             COALESCE(SUM(${BILLING_NET}),0) AS total_minor
      FROM invoices i
      LEFT JOIN suppliers s ON s.id = i.supplier_id
      LEFT JOIN invoice_lines il ON il.invoice_id = i.id
      LEFT JOIN po_lines pl ON pl.id = il.po_line_id
      GROUP BY i.id, s.name ORDER BY i.created_at DESC
    `)
  ).rows as { id: string; number: string; kind: string; status: string; currency: string; supplier: string; supplier_id: string; total_minor: string; due_date: string | null; payment_status: string }[];
  const today = todayIso();

  return (
    <div>
      <PageHeader title={t("invoices.page_title")}>
        {(user?.role === "FINANCE" || user?.role === "ADMIN") && (
          <Link href="/invoices/payments" className={BTN_SECONDARY}>
            {t("invoices.payments_link")}
          </Link>
        )}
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
              <th className="px-5 py-3">{t("invoices.kind")}</th>
              <th className="px-5 py-3">{t("common.supplier")}</th>
              <th className="px-5 py-3">{t("common.total")}</th>
              <th className="px-5 py-3">{t("common.status")}</th>
              <th className="px-5 py-3">{t("invoices.due_date")}</th>
              <th className="px-5 py-3">{t("invoices.payment_status")}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} className="border-t border-gray-100 hover:bg-[var(--bg-canvas)]">
                <td className="px-5 py-3 font-medium">
                  <Link href={`/invoices/${r.id}`} className="text-[var(--brand)] hover:underline">{r.number}</Link>
                </td>
                <td className="px-5 py-3" data-testid="kind"><KindPill kind={r.kind} /></td>
                <td className="px-5 py-3">
                  <Link href={`/suppliers/${r.supplier_id}`} className="text-[var(--brand)] hover:underline">{r.supplier ?? "-"}</Link>
                </td>
                <td className="px-5 py-3">{formatMoney(Number(r.total_minor), r.currency)}</td>
                <td className="px-5 py-3">
                  <StatusPill status={r.status} />
                </td>
                <td className="px-5 py-3" data-testid="due-date">{r.due_date === null ? "-" : formatDate(r.due_date)}</td>
                <td className="px-5 py-3" data-testid="payment-status">
                  {r.kind === "CREDIT_NOTE" ? "-" : <StatusPill status={r.payment_status} />}
                  {isInvoiceOverdue({ status: r.status, paymentStatus: r.payment_status, dueDate: r.due_date }, today) && (
                    <span className="ml-2 text-xs text-red-700">{t("invoices.overdue")}</span>
                  )}
                </td>
              </tr>
            ))}
            {rows.length === 0 && (
              <tr><td colSpan={7} className="px-5 py-8 text-center text-gray-400">{t("invoices.no_invoices_yet")}</td></tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
