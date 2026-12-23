import { sql } from "drizzle-orm";
import Link from "next/link";
import { StatusPill, BTN_SECONDARY, TABLE_HEAD, PageHeader } from "@/components/ui";
import { formatDateValue, formatMoney } from "@/lib/format";
import { db } from "@/lib/db";
import { getCurrentUser } from "@/lib/session";
import { RequisitionRowActions } from "@/components/RequisitionRowActions";
import { t } from "@/lib/i18n";
import { resolveLocale } from "@/lib/i18n/request";

export const dynamic = "force-dynamic";



export default async function RequisitionsPage() {
  await resolveLocale();
  await getCurrentUser();
  const rows = (
    await db.execute(sql`
      SELECT r.id, r.status, r.created_at, r.currency,
             s.name AS supplier,
             COALESCE(SUM(rl.quantity * rl.unit_price_minor),0) AS total_minor
      FROM requisitions r
      LEFT JOIN suppliers s ON s.id = r.supplier_id
      LEFT JOIN requisition_lines rl ON rl.requisition_id = r.id
      GROUP BY r.id, s.name ORDER BY r.created_at DESC
    `)
  ).rows as { id: string; status: string; created_at: string; currency: string; supplier: string; total_minor: string }[];

  return (
    <div>
      <PageHeader title={t("requisitions.page_title")}>
        <Link
          href="/requisitions/new"
          className={BTN_SECONDARY}
        >
          {t("common.new_requisition")}
        </Link>
      </PageHeader>
      <div className="rounded-xl bg-white shadow-sm border border-gray-100 overflow-x-auto">
        <table className="w-full text-[13px]">
          <thead>
            <tr className={TABLE_HEAD}>
              <th className="px-5 py-3">{t("common.supplier")}</th>
              <th className="px-5 py-3">{t("common.total")}</th>
              <th className="px-5 py-3">{t("common.status")}</th>
              <th className="px-5 py-3">{t("common.created")}</th>
              <th className="px-5 py-3"><span className="sr-only">{t("requisitions.actions")}</span></th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} className="border-t border-gray-100 hover:bg-[var(--bg-canvas)]">
                <td className="px-5 py-3 font-medium">
                  <Link href={`/requisitions/${r.id}`} className="text-[var(--brand)] hover:underline">{r.supplier ?? "-"}</Link>
                </td>
                <td className="px-5 py-3">{formatMoney(Number(r.total_minor), r.currency)}</td>
                <td className="px-5 py-3">
                  <StatusPill status={r.status} />
                </td>
                <td className="px-5 py-3 text-gray-500">
                  {formatDateValue(r.created_at)}
                </td>
                <td className="px-5 py-3">
                  <RequisitionRowActions requisitionId={r.id} status={r.status} />
                </td>
              </tr>
            ))}
            {rows.length === 0 && (
              <tr><td colSpan={5} className="px-5 py-8 text-center text-gray-400">{t("common.no_requisitions_yet")}</td></tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
