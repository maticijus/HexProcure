import { ArchiveButton } from "@/components/admin/ArchiveButton";
import { CsvUpload } from "@/components/admin/CsvUpload";
import { MasterDataForm, type FieldSpec } from "@/components/admin/MasterDataForm";
import { NoAccess, userWithRole } from "@/components/admin/AdminFrame";
import { ActivePill, Card, TABLE_HEAD, PageHeader } from "@/components/ui";
import { listSuppliers } from "@/lib/services/master-data/suppliers";
import { t } from "@/lib/i18n";

export const dynamic = "force-dynamic";

const FIELDS: FieldSpec[] = [
  { name: "name", label: t("common.name"), kind: "text", required: true },
  { name: "email", label: t("admin.order_email"), kind: "email", hint: t("admin.order_email_hint") },
];

export default async function AdminSuppliersPage({ searchParams }: { searchParams: Promise<{ edit?: string }> }) {
  const user = await userWithRole(["ADMIN", "FINANCE"]);
  if (!user) return <NoAccess title={t("admin.manage_suppliers")} who={t("admin.who_admin_finance")} />;
  const { edit } = await searchParams;
  const rows = await listSuppliers({ includeArchived: true });
  const editing = rows.find((s) => s.id === edit && !s.archivedAt);

  return (
    <div>
      <PageHeader title={t("admin.manage_suppliers")} />
      {editing ? (
        <MasterDataForm
          key={editing.id}
          title={t("admin.edit_name", { name: editing.name })}
          path={`/api/v1/suppliers/${editing.id}`}
          method="PATCH"
          fields={FIELDS}
          initial={{ name: editing.name, email: editing.email ?? "" }}
          submitLabel={t("admin.save_changes")}
          doneHref="/admin/suppliers"
        />
      ) : (
        <MasterDataForm title={t("admin.add_a_supplier")} path="/api/v1/suppliers" method="POST" fields={FIELDS} submitLabel={t("admin.add_supplier")} doneHref="/admin/suppliers" />
      )}
      {user.role === "ADMIN" && <CsvUpload path="/api/v1/suppliers/import" header="name,email" />}
      <Card title={t("common.suppliers")}>
        <table className="w-full text-[13px]">
          <thead>
            <tr className={TABLE_HEAD}>
              <th className="px-5 py-3">{t("common.name")}</th>
              <th className="px-5 py-3">{t("admin.order_email")}</th>
              <th className="px-5 py-3">{t("common.status")}</th>
              <th className="px-5 py-3" />
            </tr>
          </thead>
          <tbody>
            {rows.map((s) => (
              <tr key={s.id} className="border-t border-gray-100">
                <td className="px-5 py-3 font-medium">{s.name}</td>
                <td className="px-5 py-3 text-gray-500">{s.email ?? "-"}</td>
                <td className="px-5 py-3"><ActivePill archived={!!s.archivedAt} /></td>
                <td className="px-5 py-3 text-right space-x-4">
                  {!s.archivedAt && <a href={`/admin/suppliers?edit=${s.id}`} className="text-[13px] font-semibold text-[var(--brand)] hover:underline">{t("admin.edit")}</a>}
                  {!s.archivedAt && user.role === "ADMIN" && <ArchiveButton path={`/api/v1/suppliers/${s.id}/archive`} />}
                </td>
              </tr>
            ))}
            {rows.length === 0 && (
              <tr><td colSpan={4} className="px-5 py-8 text-center text-gray-400">{t("common.no_suppliers_yet")}</td></tr>
            )}
          </tbody>
        </table>
      </Card>
    </div>
  );
}
