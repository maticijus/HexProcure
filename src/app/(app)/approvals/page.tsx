import { sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { getCurrentUser } from "@/lib/session";
import { ApprovalActions } from "@/components/ApprovalActions";
import { formatMoney } from "@/lib/format";
import { enumLabel, t } from "@/lib/i18n";
import { agentPriceLabels, agentSubmitters, requisitionSummaries } from "@/lib/services/requisition-attribution";
import { TABLE_HEAD, PageHeader } from "@/components/ui";
import { resolveLocale } from "@/lib/i18n/request";

export const dynamic = "force-dynamic";

export default async function ApprovalsPage() {
  await resolveLocale();
  const user = await getCurrentUser();
  if (!user) return null;
  const rows = (
    await db.execute(sql`
      SELECT a.id, a.approver_role, r.id AS req_id, r.requester_id, r.currency, s.name AS supplier,
             COALESCE(SUM(rl.quantity * rl.unit_price_minor),0) AS total_minor
      FROM approvals a
      JOIN requisitions r ON r.id = a.requisition_id
      LEFT JOIN suppliers s ON s.id = r.supplier_id
      LEFT JOIN requisition_lines rl ON rl.requisition_id = r.id
      WHERE a.decision IS NULL AND a.superseded_at IS NULL AND r.status = 'SUBMITTED'
        AND (a.approver_role = ${user.role} OR ${user.role} = 'ADMIN')
      GROUP BY a.id, r.id, r.requester_id, s.name ORDER BY r.created_at
    `)
  ).rows as { id: string; approver_role: string; req_id: string; requester_id: string; currency: string; supplier: string; total_minor: string }[];

  const ids = rows.map((r) => r.req_id);
  const [agentPrices, submitters, summaries] = await Promise.all([agentPriceLabels(ids), agentSubmitters(ids), requisitionSummaries(ids)]);

  return (
    <div>
      <PageHeader title={t("approvals.approval_inbox")} subtitle={t("approvals.waiting", { role: enumLabel("role", user.role) })} />
      <div className="rounded-xl bg-white shadow-sm border border-gray-100 overflow-x-auto">
        <table className="w-full text-[13px]">
          <thead>
            <tr className={TABLE_HEAD}>
              <th className="px-5 py-3">{t("common.requisition")}</th>
              <th className="px-5 py-3">{t("common.supplier")}</th>
              <th className="px-5 py-3">{t("common.total")}</th>
              <th className="px-5 py-3">{t("approvals.action")}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} className="border-t border-gray-100 hover:bg-[var(--bg-canvas)]">
                <td className="px-5 py-3">
                  {summaries.has(r.req_id) && (
                    <div className="font-medium">
                      {summaries.get(r.req_id)!.first}
                      {summaries.get(r.req_id)!.more > 0 && ` ${t("approvals.and_more", { count: summaries.get(r.req_id)!.more })}`}
                    </div>
                  )}
                  {submitters.has(r.req_id) && <div className="text-xs font-semibold text-amber-700">{t(submitters.get(r.req_id)!.submitted ? "approvals.submitted_by_agent" : "approvals.created_by_agent", { label: submitters.get(r.req_id)!.label })}</div>}
                  <div className="font-mono text-xs text-gray-400">{r.req_id.slice(0, 8)}…</div>
                  {agentPrices.has(r.req_id) && <div className="text-xs text-gray-500">{t("sourcing.prices_by_agent", { label: agentPrices.get(r.req_id)! })}</div>}
                </td>
                <td className="px-5 py-3 font-medium">{r.supplier ?? "-"}</td>
                <td className="px-5 py-3">{formatMoney(Number(r.total_minor), r.currency)}</td>
                <td className="px-5 py-3"><ApprovalActions approvalId={r.id} canApprove={r.requester_id !== user.id} /></td>
              </tr>
            ))}
            {rows.length === 0 && (
              <tr><td colSpan={4} className="px-5 py-8 text-center text-gray-400">{t("approvals.nothing_pending_inbox_zero")}</td></tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
