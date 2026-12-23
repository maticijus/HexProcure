import Link from "next/link";
import { notFound } from "next/navigation";
import { asc, isNull } from "drizzle-orm";
import { Card, Fact, StatusPill, TABLE_HEAD, PageHeader } from "@/components/ui";
import { ComparisonTable } from "@/components/sourcing/ComparisonTable";
import { QuoteForm } from "@/components/sourcing/QuoteForm";
import { RfqActions } from "@/components/sourcing/RfqActions";
import { db } from "@/lib/db";
import { costCenters } from "@/lib/db/schema";
import { isUuid } from "@/lib/ids";
import { getCurrentUser } from "@/lib/session";
import { DomainError } from "@/lib/services/p2p";
import { getRfq } from "@/lib/services/sourcing";
import { t } from "@/lib/i18n";
import { formatDateValue } from "@/lib/format";
import { resolveLocale } from "@/lib/i18n/request";

export const dynamic = "force-dynamic";

const BUYERS = ["MANAGER", "FINANCE", "ADMIN"];
const fmt = formatDateValue;

export default async function RfqDetailPage({ params }: { params: Promise<{ id: string }> }) {
  await resolveLocale();
  const { id } = await params;
  const user = await getCurrentUser();
  if (!user || !isUuid(id)) notFound();
  const rfq = await getRfq(id).catch((e) => {
    if (e instanceof DomainError && e.code === "NOT_FOUND") return null;
    throw e;
  });
  if (!rfq) notFound();

  const buyer = BUYERS.includes(user.role);
  const open = rfq.status === "SENT" || rfq.status === "CLOSED";
  const needsCostCenter = open && buyer && !rfq.costCenterId;
  const options = needsCostCenter
    ? await db.select({ id: costCenters.id, name: costCenters.name }).from(costCenters).where(isNull(costCenters.archivedAt)).orderBy(asc(costCenters.name))
    : null;

  return (
    <div>
      <PageHeader title={`${rfq.number}: ${rfq.title}`}>
        <span data-testid="status"><StatusPill status={rfq.status} /></span>
      </PageHeader>
      <Link href="/sourcing" className="mb-4 block w-fit text-[13px] text-gray-500 hover:underline">{t("sourcing.back")}</Link>
      <Card>
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4 p-5">
          <Fact label={t("common.currency")}>{rfq.currency}</Fact>
          <Fact label={t("sourcing.due")}>{rfq.dueDate ? fmt(rfq.dueDate) : t("sourcing.no_date")}</Fact>
          <Fact label={t("common.cost_center")}>{rfq.costCenter ?? "-"}</Fact>
          <Fact label={t("categories.category")}>
            {rfq.categoryId ? <Link href={`/categories/${rfq.categoryId}`} className="text-[var(--brand)] hover:underline">{rfq.category}</Link> : t("categories.uncategorised")}
          </Fact>
          <Fact label={t("sourcing.created_by")}>{rfq.createdByName}</Fact>
        </div>
        {rfq.description && <p className="px-5 pb-5 text-[13px] text-gray-700">{rfq.description}</p>}
      </Card>
      <RfqActions rfqId={rfq.id} status={rfq.status} buyer={buyer} creator={rfq.createdBy === user.id} />
      {rfq.requisitionId && (
        <p className="mb-6 text-[13px]">
          <Link href={`/requisitions/${rfq.requisitionId}`} className="font-semibold text-[var(--brand)] hover:underline">{t("sourcing.view_requisition")}</Link>
        </p>
      )}
      <Card title={t("common.lines")}>
        <table className="w-full text-[13px]">
          <thead><tr className={TABLE_HEAD}>
            <th className="px-5 py-3">{t("common.description")}</th><th className="px-5 py-3">{t("common.quantity")}</th>
          </tr></thead>
          <tbody>
            {rfq.lines.map((l) => (
              <tr key={l.id} className="border-t border-gray-100">
                <td className="px-5 py-3">{l.description}</td>
                <td className="px-5 py-3">{l.quantity}{l.unit ? ` ${l.unit}` : ""}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
      {rfq.status === "DRAFT" || rfq.quotes.length === 0 ? (
        <Card title={t("sourcing.invited")}>
          <ul className="divide-y divide-gray-100 text-[13px]">
            {rfq.suppliers.map((s) => (
              <li key={s.supplierId} className="px-5 py-3 flex justify-between">
                <Link href={`/suppliers/${s.supplierId}`} className="text-[var(--brand)] hover:underline">{s.name}</Link>
                <span className="text-gray-500">{s.email ?? t("sourcing.no_email")}</span>
              </li>
            ))}
          </ul>
          {rfq.status !== "DRAFT" && <p className="px-5 py-3 text-[13px] text-gray-400 border-t border-gray-100">{t("sourcing.no_quotes_yet")}</p>}
        </Card>
      ) : (
        <Card title={t("sourcing.comparison")}>
          <ComparisonTable rfq={rfq} canAward={buyer && open} canWithdraw={buyer && open} costCenters={options} />
        </Card>
      )}
      {buyer && rfq.status === "SENT" && (
        <QuoteForm rfqId={rfq.id} currency={rfq.currency} suppliers={rfq.suppliers.map((s) => ({ id: s.supplierId, name: s.name }))} lines={rfq.lines} />
      )}
    </div>
  );
}
