import { ArchiveButton } from "@/components/admin/ArchiveButton";
import { CsvUpload } from "@/components/admin/CsvUpload";
import { MasterDataForm, type FieldSpec } from "@/components/admin/MasterDataForm";
import { NoAccess, userWithRole } from "@/components/admin/AdminFrame";
import { ActivePill, Card, TABLE_HEAD, PageHeader } from "@/components/ui";
import { listCostCenters } from "@/lib/services/master-data/cost-centers";
import { t } from "@/lib/i18n";
import { resolveLocale } from "@/lib/i18n/request";

export const dynamic = "force-dynamic";

// A function, not a constant: a constant is filled when the module loads, before any request has a locale.
const formFields = (): FieldSpec[] => [{ name: "name", label: t("common.name"), kind: "text", required: true }];

export default async function AdminCostCentersPage({ searchParams }: { searchParams: Promise<{ edit?: string }> }) {
  await resolveLocale();
  const user = await userWithRole(["ADMIN"]);
  if (!user) return <NoAccess title={t("admin.manage_cost_centers")} who={t("admin.who_admin")} />;
  const { edit } = await searchParams;
  const rows = await listCostCenters({ includeArchived: true });
  const editing = rows.find((c) => c.id === edit && !c.archivedAt);

  return (
    <div>
      <PageHeader title={t("admin.manage_cost_centers")} />
      {editing ? (
        <MasterDataForm
          key={editing.id}
          title={t("admin.rename_name", { name: editing.name })}
          path={`/api/v1/cost-centers/${editing.id}`}
          method="PATCH"
          fields={formFields()}
          initial={{ name: editing.name }}
          submitLabel={t("admin.save_changes")}
          doneHref="/admin/cost-centers"
        />
      ) : (
        <MasterDataForm title={t("admin.add_a_cost_center")} path="/api/v1/cost-centers" method="POST" fields={formFields()} submitLabel={t("admin.add_cost_center")} doneHref="/admin/cost-centers" />
      )}
      <CsvUpload path="/api/v1/cost-centers/import" header="name" />
      <Card title={t("admin.cost_centers")}>
        <table className="w-full text-[13px]">
          <thead>
            <tr className={TABLE_HEAD}>
              <th className="px-5 py-3">{t("common.name")}</th>
              <th className="px-5 py-3">{t("common.status")}</th>
              <th className="px-5 py-3"><span className="sr-only">{t("admin.col_actions")}</span></th>
            </tr>
          </thead>
          <tbody>
            {rows.map((c) => (
              <tr key={c.id} className="border-t border-gray-100">
                <td className="px-5 py-3 font-medium">{c.name}</td>
                <td className="px-5 py-3"><ActivePill archived={!!c.archivedAt} /></td>
                <td className="px-5 py-3 text-right space-x-4">
                  {!c.archivedAt && <a href={`/admin/cost-centers?edit=${c.id}`} className="text-[13px] font-semibold text-[var(--brand)] hover:underline">{t("admin.rename")}</a>}
                  {!c.archivedAt && <ArchiveButton path={`/api/v1/cost-centers/${c.id}/archive`} />}
                </td>
              </tr>
            ))}
            {rows.length === 0 && (
              <tr><td colSpan={3} className="px-5 py-8 text-center text-gray-400">{t("admin.no_cost_centers_yet")}</td></tr>
            )}
          </tbody>
        </table>
      </Card>
    </div>
  );
}
