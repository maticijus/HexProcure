import Link from "next/link";
import { asc } from "drizzle-orm";
import { ArchiveButton } from "@/components/admin/ArchiveButton";
import { CsvUpload } from "@/components/admin/CsvUpload";
import { CategorySuppliersEditor, LoadStarterButton } from "@/components/admin/CategoryTools";
import { MasterDataForm, type FieldSpec } from "@/components/admin/MasterDataForm";
import { NoAccess, userWithRole } from "@/components/admin/AdminFrame";
import { ActivePill, Card, TABLE_HEAD, PageHeader } from "@/components/ui";
import { db } from "@/lib/db";
import { users } from "@/lib/db/schema";
import { listAllCategorySuppliers, listCategories, type Category } from "@/lib/services/master-data/categories";
import { listSuppliers } from "@/lib/services/master-data/suppliers";
import { t } from "@/lib/i18n";
import { resolveLocale } from "@/lib/i18n/request";

export const dynamic = "force-dynamic";

interface Params { edit?: string; suppliers?: string }

/** Top-level rows each followed by their children, so the tree reads top down. */
function inTreeOrder(rows: Category[]): { row: Category; depth: number }[] {
  const tops = rows.filter((r) => r.parentId === null);
  return tops.flatMap((top) => [
    { row: top, depth: 0 },
    ...rows.filter((r) => r.parentId === top.id).map((row) => ({ row, depth: 1 })),
  ]);
}

function fieldsFor(parents: Category[], owners: { id: string; name: string }[], withParent: boolean): FieldSpec[] {
  const parent: FieldSpec = {
    name: "parentId",
    label: t("categories.parent"),
    kind: "select",
    nullable: true,
    emptyLabel: t("categories.top_level_option"),
    options: parents.map((p) => ({ value: p.id, label: p.name })),
    hint: t("categories.parent_hint"),
  };
  return [
    { name: "name", label: t("common.name"), kind: "text", required: true },
    { name: "code", label: t("categories.code"), kind: "text", nullable: true, hint: t("categories.code_hint") },
    ...(withParent ? [parent] : []),
    {
      name: "ownerUserId",
      label: t("categories.owner"),
      kind: "select",
      nullable: true,
      emptyLabel: t("categories.no_owner_option"),
      options: owners.map((o) => ({ value: o.id, label: o.name })),
      hint: t("categories.owner_hint"),
    },
  ];
}

export default async function AdminCategoriesPage({ searchParams }: { searchParams: Promise<Params> }) {
  await resolveLocale();
  const user = await userWithRole(["ADMIN"]);
  if (!user) return <NoAccess title={t("categories.manage")} who={t("admin.who_admin")} />;
  const { edit, suppliers: supplierFor } = await searchParams;
  const [rows, owners, links, activeSuppliers] = await Promise.all([
    listCategories({ includeArchived: true }),
    db.select({ id: users.id, name: users.name }).from(users).orderBy(asc(users.name)),
    listAllCategorySuppliers(),
    listSuppliers(),
  ]);
  const active = rows.filter((c) => !c.archivedAt);
  const editing = active.find((c) => c.id === edit);
  const linking = active.find((c) => c.id === supplierFor);
  const ownerName = new Map(owners.map((o) => [o.id, o.name]));
  const parents = active.filter((c) => c.parentId === null && c.id !== editing?.id);
  const canMove = !!editing && !rows.some((c) => c.parentId === editing.id);

  return (
    <div>
      <PageHeader title={t("categories.manage")} />
      <LoadStarterButton />
      {linking && (
        <CategorySuppliersEditor
          key={linking.id}
          categoryId={linking.id}
          categoryName={linking.name}
          suppliers={activeSuppliers.map((s) => ({ id: s.id, name: s.name }))}
          initial={links.filter((l) => l.categoryId === linking.id).map((l) => ({ supplierId: l.supplierId, preferred: l.preferred }))}
        />
      )}
      {editing ? (
        <MasterDataForm
          key={editing.id}
          title={t("categories.edit_name", { name: editing.name })}
          path={`/api/v1/categories/${editing.id}`}
          method="PATCH"
          fields={fieldsFor(parents, owners, canMove)}
          initial={{ name: editing.name, code: editing.code ?? "", parentId: editing.parentId ?? "", ownerUserId: editing.ownerUserId ?? "" }}
          submitLabel={t("admin.save_changes")}
          doneHref="/admin/categories"
        />
      ) : (
        <MasterDataForm
          title={t("categories.add")}
          path="/api/v1/categories"
          method="POST"
          fields={fieldsFor(parents, owners, true)}
          submitLabel={t("categories.add_button")}
          doneHref="/admin/categories"
        />
      )}
      <CsvUpload path="/api/v1/categories/import" header="name,code,parent" />
      <Card title={t("categories.nav_label")}>
        <table className="w-full text-[13px]">
          <thead>
            <tr className={TABLE_HEAD}>
              <th className="px-5 py-3">{t("common.name")}</th>
              <th className="px-5 py-3">{t("categories.code")}</th>
              <th className="px-5 py-3">{t("categories.owner")}</th>
              <th className="px-5 py-3">{t("categories.suppliers")}</th>
              <th className="px-5 py-3">{t("common.status")}</th>
              <th className="px-5 py-3"><span className="sr-only">{t("admin.col_actions")}</span></th>
            </tr>
          </thead>
          <tbody>
            {inTreeOrder(rows).map(({ row: c, depth }) => (
              <tr key={c.id} className="border-t border-gray-100">
                <td className={`px-5 py-3 font-medium ${depth ? "pl-10" : ""}`}>
                  {c.archivedAt ? c.name : <Link href={`/categories/${c.id}`} className="text-[var(--brand)] hover:underline">{c.name}</Link>}
                </td>
                <td className="px-5 py-3 font-mono text-xs">{c.code ?? ""}</td>
                <td className="px-5 py-3">{c.ownerUserId ? ownerName.get(c.ownerUserId) ?? "" : ""}</td>
                <td className="px-5 py-3">
                  {links.filter((l) => l.categoryId === c.id).map((l) => (l.preferred ? `${l.name} (${t("categories.preferred_marker")})` : l.name)).join(", ")}
                </td>
                <td className="px-5 py-3"><ActivePill archived={!!c.archivedAt} /></td>
                <td className="px-5 py-3 text-right space-x-4 whitespace-nowrap">
                  {!c.archivedAt && <a href={`/admin/categories?edit=${c.id}`} className="inline-block py-1 text-[13px] font-semibold text-[var(--brand)] hover:underline">{t("admin.edit")}</a>}
                  {!c.archivedAt && <a href={`/admin/categories?suppliers=${c.id}`} className="inline-block py-1 text-[13px] font-semibold text-[var(--brand)] hover:underline">{t("categories.suppliers")}</a>}
                  {!c.archivedAt && <ArchiveButton path={`/api/v1/categories/${c.id}/archive`} />}
                </td>
              </tr>
            ))}
            {rows.length === 0 && (
              <tr><td colSpan={6} className="px-5 py-8 text-center text-gray-400">{t("categories.no_categories_yet")}</td></tr>
            )}
          </tbody>
        </table>
      </Card>
    </div>
  );
}
