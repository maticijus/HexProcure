import Link from "next/link";
import { notFound } from "next/navigation";
import { sql } from "drizzle-orm";
import { Card, Fact, StatusPill, TABLE_HEAD, PageHeader } from "@/components/ui";
import { RequisitionDetailActions } from "@/components/RequisitionDetailActions";
import { db } from "@/lib/db";
import { formatDateValue, formatMoney } from "@/lib/format";
import { isUuid } from "@/lib/ids";
import { mayCancel, mayEdit, mayWithdraw, type LifecycleStatus } from "@/domain/requisition-lifecycle";
import { getCurrentUser } from "@/lib/session";
import { sumLinesMinor } from "@/lib/ui-text";
import { enumLabel, t } from "@/lib/i18n";
import { agentPriceLabels, agentSubmitters } from "@/lib/services/requisition-attribution";
import { resolveLocale } from "@/lib/i18n/request";

export const dynamic = "force-dynamic";

interface Header {
  status: string; currency: string; supplier: string; cost_center: string;
  requester: string; requester_id: string; created_at: string;
}
interface Line { description: string; kind: string; quantity: number; unit_price_minor: number; category: string | null }
interface ApprovalRow {
  id: string; approver_role: string; decision: string | null; comment: string | null;
  decided_at: string | null; superseded_at: string | null; decider: string | null;
}

async function load(id: string) {
  const [header] = (await db.execute(sql`
    SELECT r.status, r.currency, r.created_at, r.requester_id, s.name AS supplier,
           c.name AS cost_center, u.name AS requester
    FROM requisitions r
    JOIN suppliers s ON s.id = r.supplier_id
    JOIN cost_centers c ON c.id = r.cost_center_id
    JOIN users u ON u.id = r.requester_id
    WHERE r.id = ${id}`)).rows as unknown as Header[];
  if (!header) return null;
  const lines = (await db.execute(sql`
    SELECT rl.description, rl.kind, rl.quantity, rl.unit_price_minor, CASE WHEN cp.name IS NULL THEN c.name ELSE cp.name || ' / ' || c.name END AS category
    FROM requisition_lines rl LEFT JOIN categories c ON c.id = rl.category_id
    LEFT JOIN categories cp ON cp.id = c.parent_id
    WHERE rl.requisition_id = ${id} ORDER BY rl.description`)).rows as unknown as Line[];
  const approvals = (await db.execute(sql`
    SELECT a.id, a.approver_role, a.decision, a.comment, a.decided_at, a.superseded_at, u.name AS decider
    FROM approvals a LEFT JOIN users u ON u.id = a.decided_by_user_id
    WHERE a.requisition_id = ${id} ORDER BY a.superseded_at NULLS LAST, a.sequence`)).rows as unknown as ApprovalRow[];
  const [po] = (await db.execute(sql`
    SELECT id FROM purchase_orders WHERE requisition_id = ${id} AND status <> 'CANCELLED' LIMIT 1`)).rows as { id: string }[];
  const [rfq] = (await db.execute(sql`SELECT id, number FROM rfqs WHERE requisition_id = ${id}`)).rows as { id: string; number: string }[];
  const agentPrices = (await agentPriceLabels([id])).get(id) ?? null;
  const submittedByAgent = (await agentSubmitters([id])).get(id) ?? null;
  return { header, lines, approvals, poId: po?.id ?? null, rfq: rfq ?? null, agentPrices, submittedByAgent };
}

export default async function RequisitionDetailPage({ params }: { params: Promise<{ id: string }> }) {
  await resolveLocale();
  const { id } = await params;
  const user = await getCurrentUser();
  if (!user || !isUuid(id)) notFound();
  const data = await load(id);
  if (!data) notFound();
  const { header, lines, approvals, poId, rfq, agentPrices, submittedByAgent } = data;
  const total = sumLinesMinor(lines.map((l) => ({ quantity: l.quantity, unitPriceMinor: l.unit_price_minor })));
  const status = header.status as LifecycleStatus;
  const who = { role: user.role, isRequester: user.id === header.requester_id };
  const pending = approvals.find((a) => a.decision === null && a.superseded_at === null && (a.approver_role === user.role || user.role === "ADMIN"));

  return (
    <div>
      <PageHeader title={t("requisitions.requisition_n", { id: id.slice(0, 8) })}>
        <span data-testid="status"><StatusPill status={header.status} /></span>
      </PageHeader>
      <Link href="/requisitions" className="mb-4 block w-fit text-[13px] text-gray-500 hover:underline">{t("requisitions.requisitions")}</Link>
      {submittedByAgent && <p className="mb-2 text-[13px] font-semibold text-amber-700">{t(submittedByAgent.submitted ? "approvals.submitted_by_agent" : "approvals.created_by_agent", { label: submittedByAgent.label })}</p>}
      {agentPrices && <p className="mb-4 text-[13px] text-amber-700">{t("sourcing.prices_by_agent", { label: agentPrices })}</p>}
      {rfq && (
        <p className="mb-4 text-[13px]">
          <Link href={`/sourcing/${rfq.id}`} className="font-semibold text-[var(--brand)] hover:underline">{t("sourcing.from_rfq", { number: rfq.number })}</Link>
        </p>
      )}
      <Card>
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4 p-5">
          <Fact label={t("common.supplier")}>{header.supplier}</Fact>
          <Fact label={t("common.cost_center")}>{header.cost_center}</Fact>
          <Fact label={t("requisitions.requester")}>{header.requester}</Fact>
          <Fact label={t("common.total")}>{formatMoney(total, header.currency)}</Fact>
        </div>
      </Card>
      <Card title={t("common.lines")}>
        <table className="w-full text-[13px]">
          <thead><tr className={TABLE_HEAD}>
            <th className="px-5 py-3">{t("common.kind")}</th><th className="px-5 py-3">{t("common.description")}</th><th className="px-5 py-3">{t("categories.category")}</th>
            <th className="px-5 py-3">{t("common.qty")}</th><th className="px-5 py-3">{t("common.unit_price")}</th><th className="px-5 py-3">{t("common.line_total")}</th>
          </tr></thead>
          <tbody>
            {lines.map((l, i) => (
              <tr key={i} className="border-t border-gray-100">
                <td className="px-5 py-3">{enumLabel("kind", l.kind)}</td>
                <td className="px-5 py-3">{l.description}</td>
                <td className="px-5 py-3">{l.category ?? t("categories.uncategorised")}</td>
                <td className="px-5 py-3">{l.quantity}</td>
                <td className="px-5 py-3">{formatMoney(l.unit_price_minor, header.currency)}</td>
                <td className="px-5 py-3">{formatMoney(l.quantity * l.unit_price_minor, header.currency)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
      <Card title={t("requisitions.approval_history")}>
        <ul className="divide-y divide-gray-100 text-[13px]">
          {approvals.map((a) => (
            <li key={a.id} className="px-5 py-3 flex justify-between">
              <span className={a.superseded_at ? "text-gray-400" : undefined}>
                {enumLabel("role", a.approver_role)}{a.decider ? `: ${a.decider}` : ""}{a.comment ? ` (${a.comment})` : ""}
                {a.superseded_at ? ` (${t("requisitions.earlier_round")})` : ""}
              </span>
              <span className="text-gray-500">
                {a.decision ? enumLabel("decision", a.decision) : t("requisitions.pending")}
                {a.decided_at ? `, ${formatDateValue(a.decided_at)}` : ""}
              </span>
            </li>
          ))}
          {approvals.length === 0 && <li className="px-5 py-3 text-gray-400">{t("requisitions.not_submitted_yet")}</li>}
        </ul>
      </Card>
      <RequisitionDetailActions
        requisitionId={id}
        canSubmit={header.status === "DRAFT" && (user.id === header.requester_id || user.role === "ADMIN")}
        canWithdraw={mayWithdraw(status, who)}
        canEdit={mayEdit(status, who)}
        canCancel={mayCancel(status, who, poId !== null)}
        pendingApprovalId={pending?.id ?? null}
        ownRequest={user.id === header.requester_id}
        canOrder={header.status === "APPROVED" && ["MANAGER", "FINANCE", "ADMIN"].includes(user.role)}
        poId={poId}
      />
    </div>
  );
}
