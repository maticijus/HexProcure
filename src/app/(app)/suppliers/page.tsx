import Link from "next/link";
import { sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { ActivePill, BTN_SECONDARY, TABLE_HEAD, PageHeader } from "@/components/ui";
import { getCurrentUser } from "@/lib/session";
import { t } from "@/lib/i18n";
import { resolveLocale } from "@/lib/i18n/request";

export default async function SuppliersPage() {
  await resolveLocale();
  const user = await getCurrentUser();
  const canManage = user?.role === "ADMIN" || user?.role === "FINANCE";
  const rows = (await db.execute(sql`SELECT id, name, email, archived_at FROM suppliers ORDER BY name`)).rows as {
    id: string; name: string; email: string | null; archived_at: string | null;
  }[];
  return (
    <div>
      <PageHeader title={t("suppliers.page_title")}>
        {canManage && (
          <Link
            href="/admin/suppliers"
            className={BTN_SECONDARY}
          >
            {t("suppliers.add_or_edit_suppliers")}
          </Link>
        )}
      </PageHeader>
      <div className="rounded-xl bg-white shadow-sm border border-gray-100 overflow-x-auto">
        <table className="w-full text-[13px]">
          <thead>
            <tr className={TABLE_HEAD}>
              <th className="px-5 py-3">{t("common.name")}</th>
              <th className="px-5 py-3">{t("common.email")}</th>
              <th className="px-5 py-3">{t("common.status")}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((s) => (
              <tr key={s.id} className="border-t border-gray-100 hover:bg-[var(--bg-canvas)]">
                <td className="px-5 py-3 font-medium">
                  <Link href={`/suppliers/${s.id}`} className="text-[var(--brand)] hover:underline">{s.name}</Link>
                </td>
                <td className="px-5 py-3 text-gray-500">{s.email ?? "-"}</td>
                <td className="px-5 py-3">
                  <ActivePill archived={!!s.archived_at} />
                </td>
              </tr>
            ))}
            {rows.length === 0 && (
              <tr><td colSpan={3} className="px-5 py-8 text-center text-gray-400">{t("common.no_suppliers_yet")}</td></tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
