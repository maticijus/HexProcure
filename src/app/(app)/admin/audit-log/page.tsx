import { displayDetail } from "@/lib/audit-detail-display";
import Link from "next/link";
import { NoAccess, userWithRole } from "@/components/admin/AdminFrame";
import { Card, INPUT, TABLE_HEAD, BTN_PRIMARY, PageHeader } from "@/components/ui";
import { db } from "@/lib/db";
import { auditEvents, users } from "@/lib/db/schema";
import { enumLabel, t } from "@/lib/i18n";
import { listAuditLog, parseAuditLogQuery } from "@/lib/services/audit-log";
import { DomainError } from "@/lib/services/p2p/shared";
import { resolveLocale } from "@/lib/i18n/request";

export const dynamic = "force-dynamic";

const ENTITY_PATHS: Record<string, string> = {
  requisition: "/requisitions",
  purchase_order: "/purchase-orders",
  invoice: "/invoices",
  supplier: "/suppliers",
  contract: "/contracts",
  rfq: "/sourcing",
};

type Params = Record<string, string | string[] | undefined>;

function toSearchParams(params: Params) {
  const out = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    const first = Array.isArray(value) ? value[0] : value;
    if (first) out.set(key, first);
  }
  return out;
}

export default async function AdminAuditLogPage({ searchParams }: { searchParams: Promise<Params> }) {
  await resolveLocale();
  const user = await userWithRole(["ADMIN"]);
  if (!user) return <NoAccess title={t("audit_log.title")} who={t("admin.who_admin")} />;

  const raw = toSearchParams(await searchParams);
  let page: Awaited<ReturnType<typeof listAuditLog>> | null = null;
  let invalid: string | null = null;
  try {
    page = await listAuditLog(parseAuditLogQuery(raw));
  } catch (error) {
    if (!(error instanceof DomainError)) throw error;
    invalid = error.message;
  }
  const [people, actions, entityTypes] = await Promise.all([
    db.select({ id: users.id, name: users.name }).from(users).orderBy(users.name),
    db.selectDistinct({ value: auditEvents.action }).from(auditEvents).orderBy(auditEvents.action),
    db.selectDistinct({ value: auditEvents.entityType }).from(auditEvents).orderBy(auditEvents.entityType),
  ]);
  const older = page?.nextCursor ? new URLSearchParams([...raw.entries()].filter(([k]) => k !== "cursor")) : null;
  older?.set("cursor", page?.nextCursor ?? "");

  return (
    <div>
      <PageHeader title={t("audit_log.title")} />
      <form method="get" className="mb-6 grid grid-cols-2 gap-4 rounded-xl border border-gray-100 bg-white p-5 shadow-sm md:grid-cols-3">
        <label className="text-xs font-medium text-gray-700">
          {t("audit_log.filter_agent")}
          <input name="agentLabel" defaultValue={raw.get("agentLabel") ?? ""} maxLength={100} className={INPUT} />
        </label>
        <label className="text-xs font-medium text-gray-700">
          {t("audit_log.filter_actor")}
          <select name="actorUserId" defaultValue={raw.get("actorUserId") ?? ""} className={INPUT}>
            <option value="">{t("audit_log.any")}</option>
            {people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </label>
        <label className="text-xs font-medium text-gray-700">
          {t("audit_log.filter_action")}
          <select name="action" defaultValue={raw.get("action") ?? ""} className={INPUT}>
            <option value="">{t("audit_log.any")}</option>
            {actions.map((a) => <option key={a.value} value={a.value}>{enumLabel("auditAction", a.value)}</option>)}
          </select>
        </label>
        <label className="text-xs font-medium text-gray-700">
          {t("audit_log.filter_entity")}
          <select name="entityType" defaultValue={raw.get("entityType") ?? ""} className={INPUT}>
            <option value="">{t("audit_log.any")}</option>
            {entityTypes.map((e) => <option key={e.value} value={e.value}>{enumLabel("auditEntity", e.value)}</option>)}
          </select>
        </label>
        <label className="text-xs font-medium text-gray-700">
          {t("audit_log.filter_from")}
          <input type="date" name="from" defaultValue={raw.get("from") ?? ""} className={INPUT} />
        </label>
        <label className="text-xs font-medium text-gray-700">
          {t("audit_log.filter_to")}
          <input type="date" name="to" defaultValue={raw.get("to") ?? ""} className={INPUT} />
        </label>
        <div className="col-span-2 flex gap-3 md:col-span-3">
          <button type="submit" className={BTN_PRIMARY}>{t("audit_log.apply")}</button>
          <Link href="/admin/audit-log" className="px-4 py-2 text-[13px] text-gray-600 underline">{t("audit_log.reset")}</Link>
        </div>
      </form>
      {invalid && <p role="alert" className="mb-4 text-[13px] text-red-700">{t("audit_log.invalid", { message: invalid })}</p>}
      <Card>
        <table className="w-full text-[13px]">
          <thead>
            <tr className={TABLE_HEAD}>
              <th className="px-5 py-3">{t("audit_log.col_time")}</th>
              <th className="px-5 py-3">{t("audit_log.col_actor")}</th>
              <th className="px-5 py-3">{t("audit_log.col_action")}</th>
              <th className="px-5 py-3">{t("audit_log.col_entity")}</th>
              <th className="px-5 py-3">{t("audit_log.col_detail")}</th>
            </tr>
          </thead>
          <tbody>
            {page?.items.map((row) => {
              const path = ENTITY_PATHS[row.entityType];
              return (
                <tr key={row.id} className="border-t border-gray-100 align-top">
                  <td className="px-5 py-3 whitespace-nowrap">{t("audit_log.time_utc", { time: row.createdAt.toISOString().slice(0, 16).replace("T", " ") })}</td>
                  <td className="px-5 py-3">
                    <div>{row.actor ?? t("audit_log.system")}</div>
                    {row.via && (
                      <div className="text-xs text-gray-500">
                        {row.via.kind === "agent" && row.via.label ? t("audit_log.via_agent", { label: row.via.label }) : t("audit_log.via_token")}
                      </div>
                    )}
                  </td>
                  <td className="px-5 py-3 text-xs" title={row.action}>{enumLabel("auditAction", row.action)}</td>
                  <td className="px-5 py-3">
                    {path ? (
                      <Link href={`${path}/${row.entityId}`} className="underline">{enumLabel("auditEntity", row.entityType)}</Link>
                    ) : (
                      enumLabel("auditEntity", row.entityType)
                    )}
                  </td>
                  <td className="px-5 py-3 text-xs text-gray-600">
                    {displayDetail(row.detail, row.currency).map(([k, v]) => <div key={k}>{k}: {v}</div>)}
                  </td>
                </tr>
              );
            })}
            {page && page.items.length === 0 && (
              <tr><td colSpan={5} className="px-5 py-6 text-gray-500">{t("audit_log.empty")}</td></tr>
            )}
          </tbody>
        </table>
      </Card>
      {older && (
        <p className="mt-4">
          <Link href={`/admin/audit-log?${older.toString()}`} className="text-[13px] underline">{t("audit_log.older")}</Link>
        </p>
      )}
    </div>
  );
}
