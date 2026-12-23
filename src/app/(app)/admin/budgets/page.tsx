import { ArchiveButton } from "@/components/admin/ArchiveButton";
import { MasterDataForm, type FieldSpec } from "@/components/admin/MasterDataForm";
import { NoAccess, userWithRole } from "@/components/admin/AdminFrame";
import { ActivePill, Card, TABLE_HEAD, PageHeader } from "@/components/ui";
import { SUPPORTED_CURRENCIES, formatMoney, toMajorUnitsInput } from "@/lib/format";
import { listBudgets } from "@/lib/services/master-data/budgets";
import { listCostCenters } from "@/lib/services/master-data/cost-centers";
import { t } from "@/lib/i18n";
import { resolveLocale } from "@/lib/i18n/request";

export const dynamic = "force-dynamic";

const CURRENCY_OPTIONS = SUPPORTED_CURRENCIES.map((c) => ({ value: c, label: c }));
const amountField = (label: string): FieldSpec => ({ name: "budgetedMinor", label, kind: "money", required: true });

export default async function AdminBudgetsPage({ searchParams }: { searchParams: Promise<{ edit?: string }> }) {
  await resolveLocale();
  const user = await userWithRole(["ADMIN", "FINANCE"]);
  if (!user) return <NoAccess title={t("admin.manage_budgets")} who={t("admin.who_admin_finance")} />;
  const { edit } = await searchParams;
  const [rows, costCenters] = await Promise.all([
    listBudgets({ includeArchived: true }),
    listCostCenters({ includeArchived: true }),
  ]);
  const ccName = new Map(costCenters.map((c) => [c.id, c.name]));
  const editing = rows.find((b) => b.id === edit && !b.archivedAt);
  const createFields: FieldSpec[] = [
    {
      name: "costCenterId",
      label: t("common.cost_center"),
      kind: "select",
      required: true,
      options: costCenters.filter((c) => !c.archivedAt).map((c) => ({ value: c.id, label: c.name })),
    },
    { name: "yearMonth", label: t("analytics.month"), kind: "month", required: true },
    amountField(t("admin.amount")),
    { name: "currency", label: t("common.currency"), kind: "select", required: true, options: CURRENCY_OPTIONS },
  ];

  return (
    <div>
      <PageHeader title={t("admin.manage_budgets")} />
      {editing ? (
        <MasterDataForm
          key={editing.id}
          title={t("admin.change_budget", { month: editing.yearMonth, costCenter: ccName.get(editing.costCenterId) ?? t("admin.this_cost_center") })}
          path={`/api/v1/budgets/${editing.id}`}
          method="PATCH"
          fields={[amountField(t("admin.amount_currency", { currency: editing.currency }))]}
          initial={{ budgetedMinor: toMajorUnitsInput(editing.budgetedMinor, editing.currency), currency: editing.currency }}
          submitLabel={t("admin.save_changes")}
          doneHref="/admin/budgets"
        />
      ) : (
        <MasterDataForm
          title={t("admin.add_a_monthly_budget")}
          path="/api/v1/budgets"
          method="POST"
          fields={createFields}
          initial={{ currency: "EUR" }}
          submitLabel={t("admin.add_budget")}
          doneHref="/admin/budgets"
        />
      )}
      <Card title={t("admin.budgets")}>
        <table className="w-full text-[13px]">
          <thead>
            <tr className={TABLE_HEAD}>
              <th className="px-5 py-3">{t("common.cost_center")}</th>
              <th className="px-5 py-3">{t("admin.month")}</th>
              <th className="px-5 py-3">{t("admin.amount")}</th>
              <th className="px-5 py-3">{t("common.status")}</th>
              <th className="px-5 py-3"><span className="sr-only">{t("admin.col_actions")}</span></th>
            </tr>
          </thead>
          <tbody>
            {rows.map((b) => (
              <tr key={b.id} className="border-t border-gray-100">
                <td className="px-5 py-3 font-medium">{ccName.get(b.costCenterId) ?? "-"}</td>
                <td className="px-5 py-3">{b.yearMonth}</td>
                <td className="px-5 py-3">{formatMoney(b.budgetedMinor, b.currency)}</td>
                <td className="px-5 py-3"><ActivePill archived={!!b.archivedAt} /></td>
                <td className="px-5 py-3 text-right space-x-4">
                  {!b.archivedAt && <a href={`/admin/budgets?edit=${b.id}`} className="text-[13px] font-semibold text-[var(--brand)] hover:underline">{t("admin.change_amount")}</a>}
                  {!b.archivedAt && user.role === "ADMIN" && <ArchiveButton path={`/api/v1/budgets/${b.id}/archive`} />}
                </td>
              </tr>
            ))}
            {rows.length === 0 && (
              <tr><td colSpan={5} className="px-5 py-8 text-center text-gray-400">{t("admin.no_budgets_yet")}</td></tr>
            )}
          </tbody>
        </table>
      </Card>
    </div>
  );
}
