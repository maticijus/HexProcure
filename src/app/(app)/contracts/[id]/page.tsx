import Link from "next/link";
import { notFound } from "next/navigation";
import { and, asc, eq } from "drizzle-orm";
import { ContractActions } from "@/components/ContractActions";
import { ContractAttachments } from "@/components/ContractAttachments";
import { ContractStatusPill, daysText } from "@/components/ContractBits";
import { Card, Fact, PageHeader } from "@/components/ui";
import { db } from "@/lib/db";
import { attachments, costCenters } from "@/lib/db/schema";
import { formatDate, formatMoney } from "@/lib/format";
import { isUuid } from "@/lib/ids";
import { contractView } from "@/domain/contracts";
import { getContract, type ContractView } from "@/lib/services/contracts";
import { getCurrentUser } from "@/lib/session";
import { enumLabel, t } from "@/lib/i18n";
import { resolveLocale } from "@/lib/i18n/request";

export const dynamic = "force-dynamic";

function timeline(c: Pick<ContractView, "status" | "startDate" | "noticeDeadline" | "noticePeriodDays" | "daysToDeadline" | "currentEnd" | "nextRenewalEnd" | "daysToEnd">): { date: string; text: string }[] {
  const left = (days: number) => (c.status === "ACTIVE" ? ` (${daysText(days)})` : "");
  const items = [{ date: c.startDate, text: t("contracts.timeline_start", { date: formatDate(c.startDate) }) }];
  if (c.noticeDeadline && c.noticePeriodDays) {
    items.push({ date: c.noticeDeadline, text: t("contracts.timeline_notice", { date: formatDate(c.noticeDeadline) }) + left(c.daysToDeadline!) });
  }
  if (c.currentEnd) {
    const text = c.nextRenewalEnd
      ? t("contracts.timeline_renews", { date: formatDate(c.currentEnd), until: formatDate(c.nextRenewalEnd) })
      : t("contracts.timeline_end", { date: formatDate(c.currentEnd) });
    items.push({ date: c.currentEnd, text: text + left(c.daysToEnd!) });
  }
  return items.sort((a, b) => a.date.localeCompare(b.date));
}

function Restricted() {
  return <span className="text-gray-400" data-testid="restricted">{t("contracts.restricted")}</span>;
}

export default async function ContractDetailPage({ params }: { params: Promise<{ id: string }> }) {
  await resolveLocale();
  const { id } = await params;
  const user = await getCurrentUser();
  if (!user || !isUuid(id)) notFound();
  const found = await getContract(id).catch(() => null);
  if (!found) notFound();
  const contract = contractView(user, found);
  const canWrite = user.role === "ADMIN" || user.role === "FINANCE";
  const canSeeFiles = !contract.restricted;
  const files = !canSeeFiles ? [] : await db
    .select({ id: attachments.id, filename: attachments.filename, sizeBytes: attachments.sizeBytes })
    .from(attachments)
    .where(and(eq(attachments.entityType, "contract"), eq(attachments.entityId, id)))
    .orderBy(asc(attachments.createdAt));
  const [costCenter] = !contract.restricted && contract.costCenterId
    ? await db.select({ name: costCenters.name }).from(costCenters).where(eq(costCenters.id, contract.costCenterId))
    : [];

  return (
    <div>
      <PageHeader title={`${contract.number}: ${contract.title}`}>
        <span data-testid="contract-status"><ContractStatusPill status={contract.effectiveStatus} /></span>
      </PageHeader>
      <Link href="/contracts" className="mb-4 block w-fit text-[13px] text-gray-500 hover:underline">{t("contracts.back")}</Link>
      {canWrite && <ContractActions contractId={id} status={contract.status} hasEndDate={contract.endDate !== null} />}
      <Card>
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4 p-5">
          <Fact label={t("common.supplier")}><Link href={`/suppliers/${contract.supplierId}`} className="text-[var(--brand)] hover:underline">{contract.supplierName}</Link></Fact>
          <Fact label={t("contracts.type")}>{enumLabel("contractType", contract.type)}</Fact>
          <Fact label={t("contracts.owner")}>{contract.ownerName}</Fact>
          <Fact label={t("contracts.value")}>{contract.restricted ? <Restricted /> : contract.totalValueMinor === null ? "-" : formatMoney(contract.totalValueMinor, contract.currency)}</Fact>
          <Fact label={t("contracts.notice_period_days")}>{contract.noticePeriodDays ?? t("contracts.no_notice_period")}</Fact>
          <Fact label={t("contracts.auto_renew")}>{contract.autoRenew ? t("contracts.renews_every", { months: contract.renewalTermMonths ?? 0 }) : t("common.no")}</Fact>
          <Fact label={t("categories.category")}>
            {contract.categoryId ? <Link href={`/categories/${contract.categoryId}`} data-testid="contract-category" className="text-[var(--brand)] hover:underline">{contract.categoryName}</Link> : t("categories.uncategorised")}
          </Fact>
          <Fact label={t("common.cost_center")}>{contract.restricted ? <Restricted /> : costCenter?.name ?? t("contracts.none")}</Fact>
        </div>
        {!contract.restricted && contract.notes && <p className="border-t border-gray-100 px-5 py-4 text-[13px] whitespace-pre-wrap">{contract.notes}</p>}
        {!contract.restricted && contract.terminationReason && <p className="border-t border-gray-100 px-5 py-4 text-[13px]">{t("contracts.terminated_on", { reason: contract.terminationReason })}</p>}
      </Card>
      <Card title={t("contracts.key_dates")}>
        <ol className="divide-y divide-gray-100 text-[13px]" data-testid="contract-timeline">
          {timeline(contract).map((item) => <li key={item.text} className="px-5 py-3">{item.text}</li>)}
          {!contract.endDate && <li className="px-5 py-3">{t("contracts.timeline_open_ended")}</li>}
        </ol>
      </Card>
      {canSeeFiles && (
        <Card title={t("contracts.attachments")}>
          <ContractAttachments contractId={id} items={files} canWrite={canSeeFiles} />
        </Card>
      )}
    </div>
  );
}
