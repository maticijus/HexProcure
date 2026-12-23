import Link from "next/link";
import { ContractLink, ContractStatusPill, NoticeBy } from "@/components/ContractBits";
import { TABLE_HEAD, BTN_SECONDARY, PageHeader } from "@/components/ui";
import { formatDate } from "@/lib/format";
import { listPickableCategories } from "@/lib/services/master-data/categories";
import { listSuppliers } from "@/lib/services/master-data/suppliers";
import { contractView } from "@/domain/contracts";
import { listContracts, type ContractFilters } from "@/lib/services/contracts";
import { parseContractFilters } from "@/lib/services/contracts-input";
import { DEFAULT_LIMIT } from "@/lib/services/reads";
import { getCurrentUser } from "@/lib/session";
import { enumLabel, t } from "@/lib/i18n";
import { resolveLocale } from "@/lib/i18n/request";

export const dynamic = "force-dynamic";

const STATUSES = ["DRAFT", "ACTIVE", "EXPIRING", "EXPIRED", "TERMINATED"];
const FIELD = "rounded-lg border border-[#8c8c8c] bg-white px-3 py-1.5 min-h-9 text-[13px]";

const raw = (query: Record<string, string | undefined>) => Object.entries(query).flatMap(([k, v]) => (v ? [[k, v]] : []));

function filtersFrom(query: Record<string, string | undefined>): ContractFilters {
  try {
    return parseContractFilters(new URLSearchParams(raw(query)));
  } catch {
    return {};
  }
}

export default async function ContractsPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  await resolveLocale();
  const user = await getCurrentUser();
  const query = await searchParams;
  const filters = filtersFrom(query);
  const [found, suppliers, categories] = await Promise.all([listContracts(filters), listSuppliers(), listPickableCategories()]);
  const rows = user ? found.map((c) => contractView(user, c)) : [];
  const limit = filters.limit ?? DEFAULT_LIMIT;
  const offset = filters.offset ?? 0;
  const pageHref = (to: number) => {
    const next = new URLSearchParams(raw(query));
    next.set("offset", String(to));
    return `/contracts?${next.toString()}`;
  };
  const canWrite = user?.role === "ADMIN" || user?.role === "FINANCE";

  return (
    <div>
      <PageHeader title={t("contracts.contracts")}>
        {canWrite && (
          <Link href="/contracts/new" className={BTN_SECONDARY}>
            {t("contracts.new_contract")}
          </Link>
        )}
      </PageHeader>
      <form method="get" className="flex flex-wrap items-center gap-3 mb-4">
        <select name="status" defaultValue={filters.status ?? ""} aria-label={t("common.status")} className={FIELD}>
          <option value="">{t("contracts.all_statuses")}</option>
          {STATUSES.map((s) => <option key={s} value={s}>{enumLabel("contractStatus", s)}</option>)}
        </select>
        <select name="supplierId" defaultValue={filters.supplierId ?? ""} aria-label={t("common.supplier")} className={FIELD}>
          <option value="">{t("contracts.all_suppliers")}</option>
          {suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
        <select name="categoryId" defaultValue={filters.categoryId ?? ""} aria-label={t("categories.category")} className={FIELD}>
          <option value="">{t("categories.all_categories")}</option>
          {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
        <button type="submit" className={BTN_SECONDARY}>{t("contracts.filter")}</button>
      </form>
      <div className="rounded-xl bg-white shadow-sm border border-gray-100 overflow-x-auto">
        <table className="w-full text-[13px]">
          <thead>
            <tr className={TABLE_HEAD}>
              <th className="px-5 py-3">{t("contracts.number")}</th>
              <th className="px-5 py-3">{t("contracts.contract_title")}</th>
              <th className="px-5 py-3">{t("common.supplier")}</th>
              <th className="px-5 py-3">{t("categories.category")}</th>
              <th className="px-5 py-3">{t("contracts.type")}</th>
              <th className="px-5 py-3">{t("common.status")}</th>
              <th className="px-5 py-3">{t("contracts.notice_by")}</th>
              <th className="px-5 py-3">{t("contracts.ends")}</th>
              <th className="px-5 py-3">{t("contracts.owner")}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((c) => (
              <tr key={c.id} className="border-t border-gray-100 hover:bg-[var(--bg-canvas)]">
                <td className="px-5 py-3 font-mono text-xs"><ContractLink id={c.id}>{c.number}</ContractLink></td>
                <td className="px-5 py-3 font-medium">{c.title}</td>
                <td className="px-5 py-3">{c.supplierName}</td>
                <td className="px-5 py-3 text-gray-600">{c.categoryName ?? "-"}</td>
                <td className="px-5 py-3 text-gray-600">{enumLabel("contractType", c.type)}</td>
                <td className="px-5 py-3"><ContractStatusPill status={c.effectiveStatus} /></td>
                <td className="px-5 py-3"><NoticeBy timeline={c} /></td>
                <td className="px-5 py-3">{c.currentEnd ? formatDate(c.currentEnd) : t("contracts.open_ended")}</td>
                <td className="px-5 py-3 text-gray-600">{c.ownerName}</td>
              </tr>
            ))}
            {rows.length === 0 && <tr><td colSpan={9} className="px-5 py-8 text-center text-gray-400">{t("contracts.no_contracts_yet")}</td></tr>}
          </tbody>
        </table>
      </div>
      <div className="flex gap-4 mt-4 text-[13px]">
        {offset > 0 && <Link href={pageHref(Math.max(0, offset - limit))} className="text-[var(--brand)] hover:underline">{t("contracts.previous_page")}</Link>}
        {rows.length === limit && <Link href={pageHref(offset + limit)} className="text-[var(--brand)] hover:underline">{t("contracts.next_page")}</Link>}
      </div>
    </div>
  );
}
