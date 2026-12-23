import Link from "next/link";
import { notFound } from "next/navigation";
import { sql } from "drizzle-orm";
import { ContractLink, ContractStatusPill, NoticeBy } from "@/components/ContractBits";
import { Card, Fact, StatusPill, TABLE_HEAD, PageHeader } from "@/components/ui";
import { db } from "@/lib/db";
import { formatDateValue, formatMoney } from "@/lib/format";
import { isUuid } from "@/lib/ids";
import { getCurrentUser } from "@/lib/session";
import { listSupplierRfqs } from "@/lib/services/sourcing";
import { contractView } from "@/domain/contracts";
import { listContracts } from "@/lib/services/contracts";
import { MAX_LIMIT } from "@/lib/services/reads";
import { listSupplierCategories } from "@/lib/services/master-data/categories";
import { t } from "@/lib/i18n";
import { resolveLocale } from "@/lib/i18n/request";

export const dynamic = "force-dynamic";

interface PoRow { id: string; status: string; currency: string; total_minor: string; created_at: string }
interface InvoiceRow { id: string; number: string; status: string }

export default async function SupplierDetailPage({ params }: { params: Promise<{ id: string }> }) {
  await resolveLocale();
  const { id } = await params;
  const user = await getCurrentUser();
  if (!user || !isUuid(id)) notFound();
  const [supplier] = (await db.execute(sql`SELECT name, email FROM suppliers WHERE id = ${id}`)).rows as {
    name: string; email: string | null;
  }[];
  if (!supplier) notFound();
  const pos = (await db.execute(sql`
    SELECT po.id, po.status, po.currency, po.created_at, COALESCE(SUM(pl.quantity_ordered * pl.unit_price_minor), 0) AS total_minor
    FROM purchase_orders po LEFT JOIN po_lines pl ON pl.purchase_order_id = po.id
    WHERE po.supplier_id = ${id} AND po.status = 'OPEN'
    GROUP BY po.id ORDER BY po.created_at DESC`)).rows as unknown as PoRow[];
  const invoices = (await db.execute(sql`
    SELECT id, number, status FROM invoices WHERE supplier_id = ${id} ORDER BY created_at DESC`)).rows as unknown as InvoiceRow[];
  const rfqs = await listSupplierRfqs(id);

  const supplierContracts = (await listContracts({ supplierId: id, limit: MAX_LIMIT })).map((c) => contractView(user, c));

  const supplierCategories = await listSupplierCategories(id);

  return (
    <div>
      <PageHeader title={supplier.name} />
      <Link href="/suppliers" className="mb-4 block w-fit text-[13px] text-gray-500 hover:underline">{t("common.suppliers")}</Link>
      <Card>
        <div className="grid grid-cols-2 gap-4 p-5">
          <Fact label={t("common.email")}>{supplier.email ?? "-"}</Fact>
          <Fact label={t("common.status")}>{t("suppliers.active")}</Fact>
        </div>
      </Card>
      <Card title={t("categories.supplier_categories")}>
        <ul data-testid="supplier-categories" className="divide-y divide-gray-100 text-[13px]">
          {supplierCategories.map((c) => (
            <li key={c.categoryId} className="px-5 py-3">
              {c.name}{c.preferred ? ` (${t("categories.preferred_marker")})` : ""}
            </li>
          ))}
          {supplierCategories.length === 0 && <li className="px-5 py-3 text-gray-400">{t("categories.no_categories_for_supplier")}</li>}
        </ul>
      </Card>
      <Card title={t("suppliers.open_purchase_orders")}>
        <table className="w-full text-[13px]">
          <thead><tr className={TABLE_HEAD}><th className="px-5 py-3">{t("purchaseOrders.po")}</th><th className="px-5 py-3">{t("common.total")}</th></tr></thead>
          <tbody>
            {pos.map((p) => (
              <tr key={p.id} className="border-t border-gray-100">
                <td className="px-5 py-3">
                  <Link href={`/purchase-orders/${p.id}`} className="text-[var(--brand)] hover:underline">
                    {t("invoices.po_for_supplier", { supplier: supplier.name, date: formatDateValue(p.created_at) })}
                  </Link>
                  <div className="font-mono text-xs text-gray-400">{p.id.slice(0, 8)}</div>
                </td>
                <td className="px-5 py-3">{formatMoney(Number(p.total_minor), p.currency)}</td>
              </tr>
            ))}
            {pos.length === 0 && <tr><td colSpan={2} className="px-5 py-6 text-center text-gray-400">{t("suppliers.no_open_purchase_orders")}</td></tr>}
          </tbody>
        </table>
      </Card>
      <Card title={t("contracts.supplier_contracts")}>
        <table className="w-full text-[13px]">
          <thead><tr className={TABLE_HEAD}><th className="px-5 py-3">{t("contracts.number")}</th><th className="px-5 py-3">{t("contracts.contract_title")}</th><th className="px-5 py-3">{t("contracts.notice_by")}</th><th className="px-5 py-3">{t("common.status")}</th></tr></thead>
          <tbody>
            {supplierContracts.map((c) => (
              <tr key={c.id} className="border-t border-gray-100">
                <td className="px-5 py-3"><ContractLink id={c.id}>{c.number}</ContractLink></td>
                <td className="px-5 py-3">{c.title}</td>
                <td className="px-5 py-3"><NoticeBy timeline={c} /></td>
                <td className="px-5 py-3"><ContractStatusPill status={c.effectiveStatus} /></td>
              </tr>
            ))}
            {supplierContracts.length === 0 && <tr><td colSpan={4} className="px-5 py-6 text-center text-gray-400">{t("contracts.supplier_no_contracts")}</td></tr>}
          </tbody>
        </table>
      </Card>
      <Card title={t("common.invoices")}>
        <table className="w-full text-[13px]">
          <thead><tr className={TABLE_HEAD}><th className="px-5 py-3">{t("common.number")}</th><th className="px-5 py-3">{t("common.status")}</th></tr></thead>
          <tbody>
            {invoices.map((i) => (
              <tr key={i.id} className="border-t border-gray-100">
                <td className="px-5 py-3"><Link href={`/invoices/${i.id}`} className="text-[var(--brand)] hover:underline">{i.number}</Link></td>
                <td className="px-5 py-3"><StatusPill status={i.status} /></td>
              </tr>
            ))}
            {invoices.length === 0 && <tr><td colSpan={2} className="px-5 py-6 text-center text-gray-400">{t("suppliers.no_invoices")}</td></tr>}
          </tbody>
        </table>
      </Card>
      <Card title={t("sourcing.rfqs_for_supplier")}>
        <table className="w-full text-[13px]">
          <thead><tr className={TABLE_HEAD}>
            <th className="px-5 py-3">{t("sourcing.rfq")}</th><th className="px-5 py-3">{t("sourcing.col_title")}</th>
            <th className="px-5 py-3">{t("common.status")}</th><th className="px-5 py-3">{t("sourcing.quote_status")}</th>
            <th className="px-5 py-3">{t("common.total")}</th>
          </tr></thead>
          <tbody>
            {rfqs.map((r) => (
              <tr key={r.rfqId} className="border-t border-gray-100">
                <td className="px-5 py-3 font-mono text-xs"><Link href={`/sourcing/${r.rfqId}`} className="text-[var(--brand)] hover:underline">{r.number}</Link></td>
                <td className="px-5 py-3">{r.title}</td>
                <td className="px-5 py-3"><StatusPill status={r.rfqStatus} /></td>
                <td className="px-5 py-3">
                  {r.quoteStatus ? <StatusPill status={r.quoteStatus} /> : t("sourcing.no_quote")}
                  {r.awarded && <span className="ml-2 text-xs font-semibold text-green-800">✓ {t("sourcing.awarded")}</span>}
                </td>
                <td className="px-5 py-3">{r.totalMinor === null ? "-" : formatMoney(r.totalMinor, r.currency)}</td>
              </tr>
            ))}
            {rfqs.length === 0 && <tr><td colSpan={5} className="px-5 py-6 text-center text-gray-400">{t("sourcing.no_rfqs_for_supplier")}</td></tr>}
          </tbody>
        </table>
      </Card>
    </div>
  );
}
