import { getCurrentUser } from "@/lib/session";
import { formatMoney } from "@/lib/format";
import { agingReport } from "@/lib/services/payables";
import { AGING_BUCKETS, type BucketSums } from "@/domain/payables";
import { t } from "@/lib/i18n";
import { BTN_SECONDARY, TABLE_HEAD, PageHeader } from "@/components/ui";
import { resolveLocale } from "@/lib/i18n/request";

export const dynamic = "force-dynamic";

const BUCKET_LABELS = {
  notDue: "analytics.aging_not_due",
  d1_30: "analytics.aging_1_30",
  d31_60: "analytics.aging_31_60",
  d61_90: "analytics.aging_61_90",
  over90: "analytics.aging_over_90",
  noDueDate: "analytics.aging_no_due_date",
} as const;

export default async function AgingPage() {
  await resolveLocale();
  const user = await getCurrentUser();
  if (!user || (user.role !== "FINANCE" && user.role !== "ADMIN")) {
    return (
      <div>
        <PageHeader title={t("analytics.aging")} />
        <p className="rounded-xl bg-white p-6 shadow-sm border border-gray-100 text-gray-500">{t("analytics.aging_no_access")}</p>
      </div>
    );
  }

  const report = await agingReport();
  const cells = (currency: string, s: BucketSums) => (
    <>
      {AGING_BUCKETS.map((b) => (
        <td key={b} className="px-5 py-3">{formatMoney(s[b], currency)}</td>
      ))}
      <td className="px-5 py-3 font-medium">{formatMoney(s.totalMinor, currency)}</td>
    </>
  );

  return (
    <div>
      <PageHeader title={t("analytics.aging_title")}>
        <a href="/api/v1/analytics/aging?format=csv" className={BTN_SECONDARY}>{t("analytics.aging_download")}</a>
      </PageHeader>
      <p className="mb-4 text-[13px] text-gray-500">{t("analytics.aging_as_of", { date: report.asOf })}</p>
      {report.truncated && <p role="alert" className="mb-4 text-[13px] text-amber-700">{t("analytics.aging_truncated")}</p>}
      {report.currencies.length === 0 && <p className="text-gray-400 py-8 text-center">{t("analytics.aging_empty")}</p>}
      {report.currencies.map((c) => (
        <div key={c.currency} className="mb-6">
          <div className="text-xs text-gray-500 mb-2">{c.currency}</div>
          <div className="rounded-xl overflow-x-auto shadow-sm border border-gray-100 bg-white">
            <table data-testid="aging-table" className="w-full text-[13px]">
              <thead>
                <tr className={TABLE_HEAD}>
                  <th className="px-5 py-3">{t("common.supplier")}</th>
                  {AGING_BUCKETS.map((b) => (
                    <th key={b} className="px-5 py-3">{t(BUCKET_LABELS[b])}</th>
                  ))}
                  <th className="px-5 py-3">{t("analytics.aging_total")}</th>
                </tr>
              </thead>
              <tbody>
                {c.suppliers.map((s) => (
                  <tr key={s.supplierId} data-testid="aging-row" className="border-t border-gray-100">
                    <td className="px-5 py-3 font-medium">
                      {s.supplierName}
                      {s.taxUnknown && (
                        <span title={t("analytics.aging_tax_unknown_note")} className="ml-2 text-xs text-amber-700">{t("analytics.aging_tax_unknown")}</span>
                      )}
                    </td>
                    {cells(c.currency, s)}
                  </tr>
                ))}
                <tr data-testid="aging-total" className="border-t border-gray-200 font-semibold">
                  <td className="px-5 py-3">
                    {t("analytics.aging_total")}
                    {c.total.taxUnknown && (
                      <span title={t("analytics.aging_tax_unknown_note")} className="ml-2 text-xs text-amber-700">{t("analytics.aging_tax_unknown")}</span>
                    )}
                  </td>
                  {cells(c.currency, c.total)}
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      ))}
    </div>
  );
}
