import { getCurrentUser } from "@/lib/session";
import { formatMoney } from "@/lib/format";
import { spendByGroup, type AnalyticsGroupBy } from "@/lib/services/analytics";
import { t } from "@/lib/i18n";
import { AccrualsView } from "./AccrualsView";
import { barWidthPercent } from "./bar-width";
import { BTN_PRIMARY, BTN_SECONDARY, TABLE_HEAD, PageHeader } from "@/components/ui";
import { resolveLocale } from "@/lib/i18n/request";

export const dynamic = "force-dynamic";


export default async function AnalyticsPage({
  searchParams,
}: {
  searchParams: Promise<{ by?: string; level?: string; group?: string; asOf?: string }>;
}) {
  await resolveLocale();
  const user = await getCurrentUser();
  if (!user || (user.role !== "FINANCE" && user.role !== "ADMIN")) {
    return (
      <div>
        <PageHeader title={t("analytics.analytics")} />
        <p className="rounded-xl bg-white p-6 shadow-sm border border-gray-100 text-gray-500">
          {t("analytics.spend_analytics_are_available_to")}
        </p>
      </div>
    );
  }

  const { by = "supplier", level, group, asOf } = await searchParams;
  const validBy = ["supplier", "costCenter", "category", "month", "accruals"].includes(by) ? by : "supplier";
  const validLevel = level === "leaf" ? "leaf" : "top";
  const link = (b: string, label: string, query = "") => (
    <a
      href={`/analytics?by=${b}${query}`}
      className={validBy === b ? BTN_PRIMARY : BTN_SECONDARY}
    >
      {label}
    </a>
  );
  const tabs = (
    <div className="flex gap-2">
      {link("supplier", t("common.supplier"))}
      {link("costCenter", t("common.cost_center"))}
      {link("category", t("categories.by_category"))}
      {link("month", t("analytics.month"))}
      {link("accruals", t("analytics.accruals"))}
      <a href="/analytics/aging" className={BTN_SECONDARY}>{t("analytics.aging")}</a>
    </div>
  );

  if (validBy === "accruals") {
    return (
      <div>
        <PageHeader title={t("analytics.spend_analytics")}>{tabs}</PageHeader>
        <AccrualsView group={group} asOf={asOf} />
      </div>
    );
  }

  const rows = (await spendByGroup({ groupBy: validBy as AnalyticsGroupBy, level: validLevel })).sort(
    (x, y) => x.currency.localeCompare(y.currency) || y.totalMinor - x.totalMinor,
  );

  const maxByCurrency = new Map<string, number>();
  for (const r of rows) {
    maxByCurrency.set(r.currency, Math.max(maxByCurrency.get(r.currency) ?? 1, r.totalMinor));
  }
  const labels: Record<string, string> = {
    supplier: t("common.supplier"),
    costCenter: t("common.cost_center"),
    category: t("categories.by_category"),
    month: t("analytics.month"),
  };
  const label = labels[validBy];
  const rowLabel = (r: (typeof rows)[number]) => (validBy === "category" && r.categoryId === null ? t("categories.uncategorised") : r.key);

  return (
    <div>
      <PageHeader title={t("analytics.spend_analytics")}>{tabs}</PageHeader>

      {validBy === "category" && (
        <div className="flex gap-2 mb-4 text-[13px]">
          {(["top", "leaf"] as const).map((l) => (
            <a
              key={l}
              href={`/analytics?by=category&level=${l}`}
              className={`px-3 py-1 rounded-lg ${validLevel === l ? "font-semibold text-[var(--brand)]" : "text-gray-500 hover:underline"}`}
            >
              {l === "top" ? t("categories.level_top") : t("categories.level_leaf")}
            </a>
          ))}
        </div>
      )}
      <div className="rounded-xl bg-white shadow-sm border border-gray-100 p-5 space-y-3">
        {rows.map((r) => (
          <div key={`${r.key}|${r.currency}`}>
            <div className="flex justify-between text-[13px] mb-1">
              <span className="font-medium">{rowLabel(r)}</span>
              <span className="text-gray-500">
                {t("analytics.spend_line", { amount: formatMoney(r.totalMinor, r.currency), count: r.documentCount })}
              </span>
            </div>
            <div className="h-1.5 rounded-[3px] bg-[var(--track-bg)] overflow-hidden">
              <div
                className="h-full rounded-full bg-[var(--brand-hex)]"
                style={{ width: `${barWidthPercent(r.totalMinor, maxByCurrency.get(r.currency) ?? 1)}%` }}
              />
            </div>
          </div>
        ))}
        {rows.length === 0 && (
          <p className="text-center text-gray-400 py-8">{t("analytics.no_approved_invoices_yet")}</p>
        )}
      </div>

      <div className="mt-8 rounded-xl overflow-x-auto shadow-sm border border-gray-100 bg-white">
      <table className="w-full text-[13px]">
        <thead>
          <tr className={TABLE_HEAD}>
            <th className="px-5 py-3">{label}</th>
            <th className="px-5 py-3">{t("analytics.approved_spend")}</th>
            <th className="px-5 py-3">{t("common.invoices")}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={`${r.key}|${r.currency}`} className="border-t border-gray-100">
              <td className="px-5 py-3 font-medium">{rowLabel(r)}</td>
              <td className="px-5 py-3">{formatMoney(r.totalMinor, r.currency)}</td>
              <td className="px-5 py-3">{r.documentCount}</td>
            </tr>
          ))}
        </tbody>
      </table>
      </div>
    </div>
  );
}
