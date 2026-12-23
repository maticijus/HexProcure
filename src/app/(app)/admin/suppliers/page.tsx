import { ArchiveButton } from "@/components/admin/ArchiveButton";
import { CsvUpload } from "@/components/admin/CsvUpload";
import { MasterDataForm, type FieldSpec } from "@/components/admin/MasterDataForm";
import { NoAccess, userWithRole } from "@/components/admin/AdminFrame";
import { ActivePill, Card, TABLE_HEAD, PageHeader } from "@/components/ui";
import { eq } from "drizzle-orm";
import { SupplierBankDetails, type BankDetailsView } from "@/components/admin/SupplierBankDetails";
import { db } from "@/lib/db";
import { users } from "@/lib/db/schema";
import { formatDateValue } from "@/lib/format";
import { listSuppliers } from "@/lib/services/master-data/suppliers";
import { DomainError } from "@/lib/services/p2p";
import { getBankDetails, listBankDetailStatus } from "@/lib/services/supplier-bank-details";
import { t } from "@/lib/i18n";
import { resolveLocale } from "@/lib/i18n/request";

export const dynamic = "force-dynamic";

// A function, not a constant: a constant is filled when the module loads, before any request has a locale.
const formFields = (): FieldSpec[] => [
  { name: "name", label: t("common.name"), kind: "text", required: true },
  { name: "email", label: t("admin.order_email"), kind: "email", hint: t("admin.order_email_hint") },
];

const bankLabel = (status: "CONFIRMED" | "UNCONFIRMED" | undefined) =>
  status === "CONFIRMED" ? t("admin.bank_confirmed") : status === "UNCONFIRMED" ? t("admin.bank_unconfirmed") : t("admin.bank_none_short");

async function loadBank(supplierId: string, userId: string): Promise<BankDetailsView | null> {
  try {
    const d = await getBankDetails(supplierId, userId);
    const [changer] = await db.select({ name: users.name }).from(users).where(eq(users.id, d.changedByUserId));
    return { iban: d.iban, changedById: d.changedByUserId, confirmed: d.status === "CONFIRMED", changedByName: changer?.name ?? "-", changedAt: formatDateValue(d.changedAt) };
  } catch (error) {
    if (error instanceof DomainError && error.code === "NOT_FOUND") return null;
    throw error;
  }
}

export default async function AdminSuppliersPage({ searchParams }: { searchParams: Promise<{ edit?: string }> }) {
  await resolveLocale();
  const user = await userWithRole(["ADMIN", "FINANCE"]);
  if (!user) return <NoAccess title={t("admin.manage_suppliers")} who={t("admin.who_admin_finance")} />;
  const { edit } = await searchParams;
  const rows = await listSuppliers({ includeArchived: true });
  const editing = rows.find((s) => s.id === edit && !s.archivedAt);
  const bankStatus = new Map((await listBankDetailStatus()).map((b) => [b.supplierId, b.status]));
  const bank = editing ? await loadBank(editing.id, user.id) : null;

  return (
    <div>
      <PageHeader title={t("admin.manage_suppliers")} />
      {editing ? (
        <MasterDataForm
          key={editing.id}
          title={t("admin.edit_name", { name: editing.name })}
          path={`/api/v1/suppliers/${editing.id}`}
          method="PATCH"
          fields={formFields()}
          initial={{ name: editing.name, email: editing.email ?? "" }}
          submitLabel={t("admin.save_changes")}
          doneHref="/admin/suppliers"
        />
      ) : (
        <MasterDataForm title={t("admin.add_a_supplier")} path="/api/v1/suppliers" method="POST" fields={formFields()} submitLabel={t("admin.add_supplier")} doneHref="/admin/suppliers" />
      )}
      {editing && (
        <SupplierBankDetails
          key={`${editing.id}-${bank?.iban}-${bank?.confirmed}`}
          supplierId={editing.id}
          details={bank}
          canConfirm={user.role === "ADMIN" && !!bank && bank.changedById !== user.id}
        />
      )}
      {user.role === "ADMIN" && <CsvUpload path="/api/v1/suppliers/import" header="name,email" />}
      <Card title={t("common.suppliers")}>
        <table className="w-full text-[13px]">
          <thead>
            <tr className={TABLE_HEAD}>
              <th className="px-5 py-3">{t("common.name")}</th>
              <th className="px-5 py-3">{t("admin.order_email")}</th>
              <th className="px-5 py-3">{t("admin.bank_column")}</th>
              <th className="px-5 py-3">{t("common.status")}</th>
              <th className="px-5 py-3"><span className="sr-only">{t("admin.col_actions")}</span></th>
            </tr>
          </thead>
          <tbody>
            {rows.map((s) => (
              <tr key={s.id} className="border-t border-gray-100">
                <td className="px-5 py-3 font-medium">{s.name}</td>
                <td className="px-5 py-3 text-gray-500">{s.email ?? "-"}</td>
                <td className="px-5 py-3 text-gray-500">{bankLabel(bankStatus.get(s.id))}</td>
                <td className="px-5 py-3"><ActivePill archived={!!s.archivedAt} /></td>
                <td className="px-5 py-3 text-right space-x-4">
                  {!s.archivedAt && <a href={`/admin/suppliers?edit=${s.id}`} className="text-[13px] font-semibold text-[var(--brand)] hover:underline">{t("admin.edit")}</a>}
                  {!s.archivedAt && user.role === "ADMIN" && <ArchiveButton path={`/api/v1/suppliers/${s.id}/archive`} />}
                </td>
              </tr>
            ))}
            {rows.length === 0 && (
              <tr><td colSpan={5} className="px-5 py-8 text-center text-gray-400">{t("common.no_suppliers_yet")}</td></tr>
            )}
          </tbody>
        </table>
      </Card>
    </div>
  );
}
