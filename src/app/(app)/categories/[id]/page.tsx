import Link from "next/link";
import { notFound } from "next/navigation";
import { eq } from "drizzle-orm";
import { contractView } from "@/domain/contracts";
import { ContractLink, ContractStatusPill, NoticeBy } from "@/components/ContractBits";
import { Card, Fact, StatusPill, TABLE_HEAD, PageHeader } from "@/components/ui";
import { db } from "@/lib/db";
import { users } from "@/lib/db/schema";
import { formatDate } from "@/lib/format";
import { isUuid } from "@/lib/ids";
import { getCurrentUser } from "@/lib/session";
import { listContracts } from "@/lib/services/contracts";
import { getCategory, listCategorySuppliers } from "@/lib/services/master-data/categories";
import { MAX_LIMIT } from "@/lib/services/reads";
import { listRfqs } from "@/lib/services/sourcing";
import { t } from "@/lib/i18n";
import { resolveLocale } from "@/lib/i18n/request";

export const dynamic = "force-dynamic";

export default async function CategoryDetailPage({ params }: { params: Promise<{ id: string }> }) {
  await resolveLocale();
  const { id } = await params;
  const user = await getCurrentUser();
  if (!user || !isUuid(id)) notFound();
  const category = await getCategory(id).catch(() => null);
  if (!category) notFound();
  const parent = category.parentId ? await getCategory(category.parentId) : null;
  const [owner] = category.ownerUserId
    ? await db.select({ name: users.name }).from(users).where(eq(users.id, category.ownerUserId))
    : [];
  const [suppliers, found, rfqs] = await Promise.all([
    listCategorySuppliers(id),
    listContracts({ categoryId: id, limit: MAX_LIMIT }),
    listRfqs({ categoryId: id, openOnly: true, limit: MAX_LIMIT, offset: 0 }),
  ]);
  const contracts = found.map((c) => contractView(user, c));
  const preferred = suppliers.filter((s) => s.preferred);

  return (
    <div>
      <PageHeader title={category.name} />
      {user.role === "ADMIN" && <Link href="/admin/categories" className="mb-4 block w-fit text-[13px] text-gray-500 hover:underline">{t("categories.back")}</Link>}
      <Card>
        <div className="grid grid-cols-2 md:grid-cols-3 gap-4 p-5" data-testid="category-facts">
          <Fact label={t("categories.parent_label")}>{parent?.name ?? t("categories.level_top")}</Fact>
          <Fact label={t("categories.owner")}>{owner?.name ?? t("categories.no_owner")}</Fact>
          <Fact label={t("categories.preferred_suppliers")}>
            {preferred.length === 0 ? t("categories.no_suppliers") : preferred.map((s) => s.name).join(", ")}
          </Fact>
        </div>
      </Card>
      <Card title={t("categories.contracts_block")}>
        <table className="w-full text-[13px]" data-testid="category-contracts">
          <thead>
            <tr className={TABLE_HEAD}>
              <th className="px-5 py-3">{t("contracts.number")}</th>
              <th className="px-5 py-3">{t("contracts.contract_title")}</th>
              <th className="px-5 py-3">{t("categories.contract_supplier")}</th>
              <th className="px-5 py-3">{t("common.status")}</th>
              <th className="px-5 py-3">{t("contracts.notice_by")}</th>
            </tr>
          </thead>
          <tbody>
            {contracts.map((c) => (
              <tr key={c.id} className="border-t border-gray-100">
                <td className="px-5 py-3 font-mono text-xs"><ContractLink id={c.id}>{c.number}</ContractLink></td>
                <td className="px-5 py-3">{c.title}</td>
                <td className="px-5 py-3">{c.supplierName}</td>
                <td className="px-5 py-3"><ContractStatusPill status={c.effectiveStatus} /></td>
                <td className="px-5 py-3"><NoticeBy timeline={c} /></td>
              </tr>
            ))}
            {contracts.length === 0 && <tr><td colSpan={5} className="px-5 py-6 text-center text-gray-400">{t("categories.no_contracts")}</td></tr>}
          </tbody>
        </table>
      </Card>
      <Card title={t("categories.open_rfqs_block")}>
        <table className="w-full text-[13px]" data-testid="category-rfqs">
          <thead>
            <tr className={TABLE_HEAD}>
              <th className="px-5 py-3">{t("categories.rfq_number")}</th>
              <th className="px-5 py-3">{t("categories.rfq_title")}</th>
              <th className="px-5 py-3">{t("common.status")}</th>
              <th className="px-5 py-3">{t("categories.rfq_due")}</th>
            </tr>
          </thead>
          <tbody>
            {rfqs.map((r) => (
              <tr key={r.id} className="border-t border-gray-100">
                <td className="px-5 py-3 font-mono text-xs"><Link href={`/sourcing/${r.id}`} className="text-[var(--brand)] hover:underline">{r.number}</Link></td>
                <td className="px-5 py-3">{r.title}</td>
                <td className="px-5 py-3"><StatusPill status={r.status} /></td>
                <td className="px-5 py-3">{r.dueDate ? formatDate(r.dueDate) : "-"}</td>
              </tr>
            ))}
            {rfqs.length === 0 && <tr><td colSpan={4} className="px-5 py-6 text-center text-gray-400">{t("categories.no_open_rfqs")}</td></tr>}
          </tbody>
        </table>
      </Card>
    </div>
  );
}
