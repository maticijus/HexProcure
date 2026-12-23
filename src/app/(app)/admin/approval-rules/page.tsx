import { ArchiveButton } from "@/components/admin/ArchiveButton";
import { MasterDataForm, type FieldSpec } from "@/components/admin/MasterDataForm";
import { NoAccess, userWithRole } from "@/components/admin/AdminFrame";
import { ActivePill, Card, PageHeader, TABLE_HEAD } from "@/components/ui";
import { SUPPORTED_CURRENCIES, formatMoney, toMajorUnitsInput } from "@/lib/format";
import { APPROVER_ROLES, listApprovalRules } from "@/lib/services/master-data/approval-rules";
import { t } from "@/lib/i18n";
import { resolveLocale } from "@/lib/i18n/request";

export const dynamic = "force-dynamic";

// Functions, not constants: a constant is filled when the module loads, before any request has a locale.
const roleLabels = (): Record<string, string> => ({
  MANAGER: t("admin.role_manager"),
  FINANCE: t("admin.role_finance"),
  ADMIN: t("admin.role_admin"),
});

const formFields = (roles: Record<string, string>): FieldSpec[] => [
  { name: "minMinor", label: t("admin.from_amount"), kind: "money", required: true, hint: t("admin.from_amount_hint") },
  { name: "maxMinor", label: t("admin.up_to_amount"), kind: "money", hint: t("admin.up_to_amount_hint") },
  {
    name: "approverRole",
    label: t("admin.approved_by"),
    kind: "select",
    required: true,
    options: APPROVER_ROLES.map((r) => ({ value: r, label: roles[r] })),
  },
  { name: "currency", label: t("common.currency"), kind: "select", required: true, options: SUPPORTED_CURRENCIES.map((c) => ({ value: c, label: c })) },
  { name: "sequence", label: t("admin.step_number"), kind: "number", hint: t("admin.step_number_hint") },
];

export default async function AdminApprovalRulesPage({ searchParams }: { searchParams: Promise<{ edit?: string }> }) {
  await resolveLocale();
  const user = await userWithRole(["ADMIN"]);
  if (!user) return <NoAccess title={t("admin.manage_approval_rules")} who={t("admin.who_admin")} />;
  const { edit } = await searchParams;
  const roles = roleLabels();
  const fields = formFields(roles);
  const rows = await listApprovalRules({ includeArchived: true });
  const editing = rows.find((r) => r.id === edit && !r.archivedAt);

  return (
    <div>
      <PageHeader title={t("admin.manage_approval_rules")} />
      <p className="text-[13px] text-gray-500 mb-6">
        {t("admin.a_requisition_is_approved_by")}
      </p>
      {editing ? (
        <MasterDataForm
          key={editing.id}
          title={t("admin.edit_step", { sequence: editing.sequence })}
          path={`/api/v1/approval-rules/${editing.id}`}
          method="PATCH"
          fields={fields}
          initial={{
            minMinor: toMajorUnitsInput(editing.minMinor, editing.currency),
            maxMinor: editing.maxMinor === null ? "" : toMajorUnitsInput(editing.maxMinor, editing.currency),
            approverRole: editing.approverRole,
            currency: editing.currency,
            sequence: String(editing.sequence),
          }}
          submitLabel={t("admin.save_changes")}
          doneHref="/admin/approval-rules"
        />
      ) : (
        <MasterDataForm
          title={t("admin.add_an_approval_rule")}
          path="/api/v1/approval-rules"
          method="POST"
          fields={fields}
          initial={{ currency: "EUR" }}
          submitLabel={t("admin.add_rule")}
          doneHref="/admin/approval-rules"
        />
      )}
      <Card title={t("admin.approval_rules")}>
        <table className="w-full text-[13px]">
          <thead>
            <tr className={TABLE_HEAD}>
              <th className="px-5 py-3">{t("admin.step")}</th>
              <th className="px-5 py-3">{t("admin.amount_range")}</th>
              <th className="px-5 py-3">{t("admin.approved_by")}</th>
              <th className="px-5 py-3">{t("common.status")}</th>
              <th className="px-5 py-3"><span className="sr-only">{t("admin.col_actions")}</span></th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} className="border-t border-gray-100">
                <td className="px-5 py-3 font-medium">{r.sequence}</td>
                <td className="px-5 py-3">
                  {r.maxMinor === null
                    ? t("admin.range_open", { min: formatMoney(r.minMinor, r.currency) })
                    : t("admin.range_closed", { min: formatMoney(r.minMinor, r.currency), max: formatMoney(r.maxMinor, r.currency) })}
                </td>
                <td className="px-5 py-3">{roles[r.approverRole] ?? r.approverRole}</td>
                <td className="px-5 py-3"><ActivePill archived={!!r.archivedAt} /></td>
                <td className="px-5 py-3 text-right space-x-4">
                  {!r.archivedAt && <a href={`/admin/approval-rules?edit=${r.id}`} className="text-[13px] font-semibold text-[var(--brand)] hover:underline">{t("admin.edit")}</a>}
                  {!r.archivedAt && <ArchiveButton path={`/api/v1/approval-rules/${r.id}/archive`} />}
                </td>
              </tr>
            ))}
            {rows.length === 0 && (
              <tr><td colSpan={5} className="px-5 py-8 text-center text-gray-400">{t("admin.no_approval_rules_yet")}</td></tr>
            )}
          </tbody>
        </table>
      </Card>
    </div>
  );
}
