import Link from "next/link";
import { StatusPill, TABLE_HEAD, BTN_SECONDARY, PageHeader } from "@/components/ui";
import { getCurrentUser } from "@/lib/session";
import { listRfqs } from "@/lib/services/sourcing";
import { t } from "@/lib/i18n";
import { formatDateValue } from "@/lib/format";
import { resolveLocale } from "@/lib/i18n/request";

export const dynamic = "force-dynamic";

export default async function SourcingPage() {
  await resolveLocale();
  await getCurrentUser();
  const rows = await listRfqs({ limit: 100, offset: 0 });
  return (
    <div>
      <PageHeader title={t("sourcing.title")}>
        <Link
          href="/sourcing/new"
          className={BTN_SECONDARY}
        >
          {t("sourcing.new_rfq")}
        </Link>
      </PageHeader>
      <div className="rounded-xl bg-white shadow-sm border border-gray-100 overflow-x-auto">
        <table className="w-full text-[13px]">
          <thead>
            <tr className={TABLE_HEAD}>
              <th className="px-5 py-3">{t("sourcing.rfq")}</th>
              <th className="px-5 py-3">{t("sourcing.col_title")}</th>
              <th className="px-5 py-3">{t("common.status")}</th>
              <th className="px-5 py-3">{t("sourcing.col_due")}</th>
              <th className="px-5 py-3">{t("sourcing.col_suppliers")}</th>
              <th className="px-5 py-3">{t("sourcing.col_quotes")}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} className="border-t border-gray-100 hover:bg-[var(--bg-canvas)]">
                <td className="px-5 py-3 font-mono text-xs">
                  <Link href={`/sourcing/${r.id}`} className="text-[var(--brand)] hover:underline">{r.number}</Link>
                </td>
                <td className="px-5 py-3 font-medium">{r.title}</td>
                <td className="px-5 py-3"><StatusPill status={r.status} /></td>
                <td className="px-5 py-3 text-gray-500">{r.dueDate ? formatDateValue(r.dueDate) : "-"}</td>
                <td className="px-5 py-3">{r.supplierCount}</td>
                <td className="px-5 py-3">{r.quoteCount}</td>
              </tr>
            ))}
            {rows.length === 0 && (
              <tr><td colSpan={6} className="px-5 py-8 text-center text-gray-400">{t("sourcing.no_rfqs")}</td></tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
