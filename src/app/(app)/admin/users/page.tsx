import { NoAccess, userWithRole } from "@/components/admin/AdminFrame";
import { UserCreateForm } from "@/components/admin/UserCreateForm";
import { UserRowActions } from "@/components/admin/UserRowActions";
import { Card, TABLE_HEAD, PageHeader } from "@/components/ui";
import { t } from "@/lib/i18n";
import { listUsers } from "@/lib/services/users";
import { resolveLocale } from "@/lib/i18n/request";

export const dynamic = "force-dynamic";

export default async function AdminUsersPage() {
  await resolveLocale();
  const me = await userWithRole(["ADMIN"]);
  if (!me) return <NoAccess title={t("admin.users_title")} who={t("admin.who_admin")} />;
  const rows = await listUsers();

  return (
    <div>
      <PageHeader title={t("admin.users_title")} />
      <UserCreateForm />
      <Card title={t("admin.users_title")}>
        <p className="px-5 pt-3 text-xs text-gray-500">{t("admin.users_change_note")}</p>
        <table className="w-full text-[13px]">
          <thead>
            <tr className={TABLE_HEAD}>
              <th className="px-5 py-3">{t("common.name")}</th>
              <th className="px-5 py-3">{t("common.email")}</th>
              <th className="px-5 py-3">{t("admin.users_role")}</th>
              <th className="px-5 py-3">{t("common.status")}</th>
              <th className="px-5 py-3"><span className="sr-only">{t("admin.col_actions")}</span></th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.id} className="border-t border-gray-100">
                <td className="px-5 py-3 font-medium">
                  {row.name} {row.id === me.id && <span className="text-xs text-gray-500">{t("admin.users_you")}</span>}
                </td>
                <td className="px-5 py-3">{row.email}</td>
                <UserRowActions user={{ id: row.id, name: row.name, role: row.role, deactivated: row.deactivatedAt !== null, hasPassword: row.hasPassword }} isSelf={row.id === me.id} />
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
    </div>
  );
}
