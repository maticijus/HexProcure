import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { Card, TABLE_HEAD, PageHeader } from "@/components/ui";
import { displayDetail, reasonLabel, refusalLabel, tokenStateLabel } from "@/lib/audit-detail-display";
import { formatMoney } from "@/lib/format";
import { enumLabel, t } from "@/lib/i18n";
import { resolveLocale } from "@/lib/i18n/request";
import { isUuid } from "@/lib/ids";
import { getAgentActivity } from "@/lib/services/agent-activity";
import { DomainError } from "@/lib/services/p2p/shared";
import { getCurrentUser } from "@/lib/session";

export const dynamic = "force-dynamic";

// The entity types the audit log links.
const ENTITY_PATHS: Record<string, string> = {
  requisition: "/requisitions",
  purchase_order: "/purchase-orders",
  invoice: "/invoices",
  supplier: "/suppliers",
  contract: "/contracts",
  rfq: "/sourcing",
};

type Params = Record<string, string | string[] | undefined>;

const utc = (date: Date) => t("audit_log.time_utc", { time: date.toISOString().slice(0, 16).replace("T", " ") });

/** A token the reader may not see and a cursor or limit that cannot be read all answer not-found. */
async function loadActivity(reader: { id: string; role: string }, id: string, params: Params) {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    const first = Array.isArray(value) ? value[0] : value;
    if (first !== undefined) query.set(key, first);
  }
  try {
    return await getAgentActivity(reader, id, query);
  } catch (error) {
    if (!(error instanceof DomainError)) throw error;
    return null;
  }
}

function Fact({ name, id, children }: { name: string; id?: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-xs font-medium text-gray-500">{name}</dt>
      <dd data-fact={id}>{children}</dd>
    </div>
  );
}

export default async function AgentActivityPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Params> }) {
  await resolveLocale();
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  const query = await searchParams;
  const activity = await loadActivity(user, (await params).id, query);
  if (!activity) notFound();
  const { token, done, refused } = activity;
  const limits = token.autoApprove;
  const money = (minor: number) => formatMoney(minor, limits!.currency);
  const here = `/admin/agent-tokens/${token.id}`;
  // loadActivity has read both already, so a value here is one the service took
  const limit = [query.limit].flat()[0];
  const onOlderPage = Boolean([query.cursor].flat()[0]);
  const pageLink = (entries: Record<string, string>) => {
    const search = new URLSearchParams(limit === undefined ? entries : { ...entries, limit }).toString();
    return search ? `${here}?${search}` : here;
  };

  return (
    <div data-testid="agent-activity">
      <PageHeader title={t("agent_activity.page_title")} />
      <p className="mb-4">
        <Link href="/admin/agent-tokens" className="text-[13px] underline">{t("agent_activity.all_tokens")}</Link>
      </p>
      <Card>
        <h2 className="px-5 py-3.5 text-sm font-semibold border-b border-gray-100 [overflow-wrap:anywhere]"><bdi>{token.label}</bdi></h2>
        <dl className="grid gap-4 p-5 text-[13px] sm:grid-cols-3">
          <Fact name={t("agent_activity.owner")}>{token.ownerName}</Fact>
          <Fact name={t("agent_tokens.col_scopes")}><span className="font-mono text-xs">{token.scopes.join(", ")}</span></Fact>
          <Fact name={t("common.status")} id="state">{tokenStateLabel(token)}</Fact>
          <Fact name={t("agent_activity.last_use")}>{token.lastUsedAt ? utc(token.lastUsedAt) : t("agent_activity.never_used")}</Fact>
          <Fact name={t("agent_tokens.col_auto_approve")}>
            {limits ? t("agent_tokens.limits_line", { perOrder: money(limits.limitMinor), perDay: money(limits.dailyLimitMinor) }) : t("agent_tokens.off")}
          </Fact>
          {limits && (
            <>
              <Fact name={t("agent_activity.spent")} id="spent">{money(limits.spentLast24hMinor)}</Fact>
              <Fact name={t("agent_activity.cancelled")} id="cancelled">{money(limits.cancelledLast24hMinor)}</Fact>
            </>
          )}
        </dl>
        {limits && <p className="px-5 pb-4 text-xs text-gray-500">{t("agent_activity.limits_currency")}</p>}
      </Card>

      <div className="mt-6">
        {onOlderPage && (
          <p className="mb-4">
            <Link href={pageLink({})} className="text-[13px] underline">{t("agent_activity.newest")}</Link>
          </p>
        )}
        <Card title={t("agent_activity.done_title")}>
          <table className="w-full text-[13px]">
            <thead>
              <tr className={TABLE_HEAD}>
                <th className="px-3 py-3 sm:px-5">{t("audit_log.col_time")}</th>
                <th className="px-3 py-3 sm:px-5">{t("audit_log.col_action")}</th>
                <th className="px-5 py-3">{t("audit_log.col_entity")}</th>
                <th className="px-5 py-3">{t("audit_log.col_detail")}</th>
              </tr>
            </thead>
            <tbody>
              {done.items.map((row) => {
                const path = ENTITY_PATHS[row.entityType];
                const reason = row.action === "SUBMITTED" ? /\breason: (\w+)/.exec(row.detail.autoApproval ?? "")?.[1] : undefined;
                // the reason stands under the action, so the detail holds the limits and the spend only
                const detail = reason ? { ...row.detail, autoApproval: row.detail.autoApproval.replace(/\breason: \w+(, )?/, "") } : row.detail;
                const keys = Object.keys(detail);
                return (
                  <tr key={row.id} data-testid="activity-row" data-kind={reason ? "sent-to-person" : "done"} data-action={row.action} className="border-t border-gray-100 align-top">
                    <td className="px-3 py-3 sm:px-5">
                      {/* a fixed width on a phone, or the column breaks the date at its hyphens */}
                      <div className="w-[5.5rem] sm:w-auto sm:whitespace-nowrap">{utc(row.createdAt)}</div>
                    </td>
                    <td className="px-3 py-3 text-xs sm:px-5">
                      {enumLabel("auditAction", row.action)}
                      {reason && (
                        <div data-testid="sent-to-person-reason" className="mt-1 w-32 font-medium text-gray-900 sm:w-48">
                          {t("agent_activity.sent_to_person", { reason: reasonLabel(reason) })}
                        </div>
                      )}
                    </td>
                    <td className="px-5 py-3">
                      {path && isUuid(row.entityId) ? (
                        <Link href={`${path}/${row.entityId}`} className="underline">{enumLabel("auditEntity", row.entityType)}</Link>
                      ) : (
                        enumLabel("auditEntity", row.entityType)
                      )}
                    </td>
                    <td className="px-5 py-3 text-xs text-gray-600">
                      <div className="w-56 sm:w-auto">
                        {displayDetail(detail, row.currency).map(([k, v], i) => <div key={k} data-key={keys[i]}>{k}: <bdi>{v}</bdi></div>)}
                      </div>
                    </td>
                  </tr>
                );
              })}
              {done.items.length === 0 && (
                <tr><td colSpan={4} className="px-5 py-6 text-gray-500">{t("agent_activity.no_done")}</td></tr>
              )}
            </tbody>
          </table>
        </Card>
        {done.nextCursor && (
          <p className="mt-4">
            <Link href={pageLink({ cursor: done.nextCursor })} className="text-[13px] underline">{t("audit_log.older")}</Link>
          </p>
        )}
      </div>

      <div className="mt-6">
        <Card title={t("agent_activity.refused_title")}>
          <table className="w-full text-[13px]">
            <thead>
              <tr className={TABLE_HEAD}>
                <th className="px-5 py-3">{t("agent_activity.col_last")}</th>
                <th className="px-5 py-3">{t("agent_activity.col_call")}</th>
                <th className="px-5 py-3">{t("agent_activity.col_status")}</th>
                <th className="px-5 py-3">{t("agent_activity.col_reason")}</th>
                <th className="px-5 py-3">{t("agent_activity.col_count")}</th>
                <th className="px-5 py-3">{t("agent_activity.col_id")}</th>
              </tr>
            </thead>
            <tbody>
              {refused.items.map((row) => (
                <tr key={[row.day, row.method, row.route, row.status, row.code].join(" ")} data-testid="activity-row" data-kind="refused" data-action={row.code} className="border-t border-gray-100 align-top">
                  <td className="px-5 py-3 whitespace-nowrap">{utc(row.lastAt)}</td>
                  <td className="px-5 py-3 font-mono text-xs">{row.method} {row.route}</td>
                  <td className="px-5 py-3">{row.status}</td>
                  <td className="px-5 py-3">{refusalLabel(row.code)}</td>
                  <td className="px-5 py-3">
                    {row.count === 1 ? t("agent_activity.count_one", { time: utc(row.firstAt) }) : t("agent_activity.count_many", { count: row.count, time: utc(row.firstAt) })}
                  </td>
                  <td className="px-5 py-3 font-mono text-xs">{row.entityId}</td>
                </tr>
              ))}
              {refused.items.length === 0 && (
                <tr><td colSpan={6} className="px-5 py-6 text-gray-500">{t("agent_activity.no_refused")}</td></tr>
              )}
            </tbody>
          </table>
          <p className="border-t border-gray-100 px-5 py-4 text-xs text-gray-500">{t("agent_activity.note", { days: refused.retentionDays })}</p>
        </Card>
      </div>
    </div>
  );
}
