import Link from "next/link";
import { PageHeader, StatusPill, BTN_SECONDARY, TABLE_HEAD } from "@/components/ui";
import { BudgetBar } from "@/components/BudgetBar";
import { formatDateValue, formatMoney } from "@/lib/format";
import { sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { monthlyBudgetOverview } from "@/lib/services/analytics";
import { getCurrentUser } from "@/lib/session";
import { QboStatusCard } from "@/components/QboStatusCard";
import { ContractsAttentionCard } from "@/components/ContractsAttentionCard";
import { t } from "@/lib/i18n";
import { resolveLocale } from "@/lib/i18n/request";

export const dynamic = "force-dynamic";

const initials = (name: string) =>
  name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join("");

const TD = "px-4 first:pl-5 last:pr-5 text-[13px] whitespace-nowrap";

export default async function DashboardPage() {
  await resolveLocale();
  const user = await getCurrentUser();
  if (!user) return null;

  const month = new Date().toISOString().slice(0, 7);
  const [counts] = (await db.execute(sql`
    SELECT
      (SELECT COUNT(*) FROM requisitions WHERE status IN ('DRAFT','SUBMITTED')) AS open_reqs,
      (SELECT COUNT(*) FROM invoices WHERE status = 'EXCEPTION') AS exception_invoices
  `).then((r) => r.rows)) as {
    open_reqs: number; exception_invoices: number;
  }[];

  const { totals: budgetRows, featured: budget } = await monthlyBudgetOverview(month);

  const recentReqs = (
    await db.execute(sql`
      SELECT r.id, r.status, r.created_at, r.currency,
             s.name AS supplier_name,
             COALESCE(SUM(rl.quantity * rl.unit_price_minor), 0) AS total_minor
      FROM requisitions r
      LEFT JOIN suppliers s ON s.id = r.supplier_id
      LEFT JOIN requisition_lines rl ON rl.requisition_id = r.id
      GROUP BY r.id, s.name
      ORDER BY r.created_at DESC
      LIMIT 6
    `)
  ).rows as {
    id: string; status: string; created_at: string; currency: string; supplier_name: string | null; total_minor: string;
  }[];

  const usage = budgetRows.find((b) => b.currency === budget?.currency);
  const usedPct =
    usage && Number(usage.budget_minor) > 0
      ? Math.min(100, Math.round((Number(usage.reserved_minor) / Number(usage.budget_minor)) * 100))
      : 0;
  const perCurrency = (pick: (b: (typeof budgetRows)[number]) => string) =>
    budgetRows.length === 0
      ? [formatMoney(0, "EUR")]
      : budgetRows.map((b) => formatMoney(Number(pick(b)), b.currency));

  const cards: { label: string; values: string[] }[] = [
    { label: t("dashboard.open_requisitions"), values: [String(counts?.open_reqs ?? 0)] },
    { label: t("dashboard.monthly_budget"), values: perCurrency((b) => b.budget_minor) },
    { label: t("dashboard.reserved_this_month"), values: perCurrency((b) => b.reserved_minor) },
    { label: t("dashboard.invoice_exceptions"), values: [String(counts?.exception_invoices ?? 0)] },
  ];
  const isFinance = user.role === "FINANCE" || user.role === "ADMIN";

  return (
    <>
      <PageHeader title={t("dashboard.welcome", { name: user.name.split(" ")[0] })} subtitle={t("dashboard.spend_overview", { month })}>
        <Link href="/requisitions/new" className={BTN_SECONDARY}>
          {t("common.new_requisition")}
        </Link>
      </PageHeader>
      <div className="flex flex-col gap-6" data-testid="dashboard">

      <div className="grid grid-cols-1 min-[960px]:grid-cols-2 min-[1180px]:grid-cols-4 gap-5 max-[960px]:gap-4">
        {cards.map((c, i) => (
          <div key={c.label} className="settle min-h-[104px] rounded-xl border border-gray-100 bg-white px-5 py-[18px] shadow-sm" style={{ animationDelay: `${i * 60}ms` }}>
            <div className="text-xs leading-4 text-gray-500">{c.label}</div>
            {c.values.map((v) => (
              <div key={v} className="mt-3 text-2xl leading-[30px] font-semibold tracking-[-0.6px] tabular-nums">{v}</div>
            ))}
          </div>
        ))}
      </div>

      <div className="grid grid-cols-1 min-[960px]:grid-cols-2 gap-5 max-[960px]:gap-4">
        {isFinance && <QboStatusCard isAdmin={user.role === "ADMIN"} />}
        <ContractsAttentionCard />
      </div>

      {budget && (
        <section className="rounded-xl border border-gray-100 bg-white px-6 py-[22px] shadow-sm">
          <h2 className="m-0 text-[15px] leading-5 font-semibold tracking-[-0.2px]">{t("dashboard.budget_title")}</h2>
          <div className="mt-[22px]">
            <div className="flex items-baseline justify-between gap-3">
              <span className="text-xs leading-4 font-medium text-gray-700">{budget.cc} ({budget.currency})</span>
              {usage && (
                <span className="text-xs leading-4 tabular-nums text-gray-500">
                  {formatMoney(Number(usage.reserved_minor), usage.currency)} / {formatMoney(Number(usage.budget_minor), usage.currency)}
                </span>
              )}
            </div>
            <BudgetBar pct={usedPct} label={`${t("dashboard.budget_title")}: ${budget.cc} (${budget.currency})`} />
            <div className="mt-2 text-xs leading-4 text-gray-500">{t("dashboard.budget_pct_utilized", { pct: usedPct })}</div>
          </div>
        </section>
      )}

      <section className="settle overflow-x-auto rounded-xl border border-gray-100 bg-white shadow-sm" style={{ animationDelay: "420ms" }}>
        <div className="flex items-center justify-between border-b border-gray-100 px-5 pt-[18px] pb-3">
          <h2 className="m-0 text-[13px] leading-5 font-semibold">{t("dashboard.recent_requisitions")}</h2>
          <Link href="/requisitions" className="text-xs leading-4 text-gray-500 transition-colors hover:text-[var(--ink-primary)]">
            {t("dashboard.view_all")}
          </Link>
        </div>
        <div className="w-full overflow-x-auto">
          <table className="w-full text-left max-[600px]:min-w-[620px]">
            <thead>
              <tr className={TABLE_HEAD}>
                <th className="px-4 py-3 first:pl-5 last:pr-5 whitespace-nowrap">{t("common.supplier")}</th>
                <th className="px-4 py-3 first:pl-5 last:pr-5 whitespace-nowrap">{t("common.total")}</th>
                <th className="px-4 py-3 first:pl-5 last:pr-5 whitespace-nowrap">{t("common.status")}</th>
                <th className="px-4 py-3 first:pl-5 last:pr-5 whitespace-nowrap">{t("common.created")}</th>
              </tr>
            </thead>
            <tbody>
              {recentReqs.map((r) => (
                <tr key={r.id} className="h-[57px] border-t border-gray-100 transition-colors hover:border-gray-300 hover:bg-[var(--bg-canvas)]">
                  <td className={TD}>
                    <span className="inline-flex items-center gap-3">
                      {r.supplier_name && (
                        <span aria-hidden className="inline-flex size-[34px] shrink-0 items-center justify-center rounded-full bg-gray-50 text-[11px] font-semibold text-gray-600">
                          {initials(r.supplier_name)}
                        </span>
                      )}
                      <Link href={`/requisitions/${r.id}`} className="text-[var(--ink-primary)] hover:underline">{r.supplier_name ?? "-"}</Link>
                    </span>
                  </td>
                  <td className={`${TD} tabular-nums`}>{formatMoney(Number(r.total_minor), r.currency)}</td>
                  <td className={TD}><StatusPill status={r.status} /></td>
                  <td className={`${TD} tabular-nums`}>{formatDateValue(r.created_at)}</td>
                </tr>
              ))}
              {recentReqs.length === 0 && (
                <tr><td colSpan={4} className="px-5 py-8 text-center text-[13px] text-gray-500">{t("common.no_requisitions_yet")}</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </section>
      </div>
    </>
  );
}
