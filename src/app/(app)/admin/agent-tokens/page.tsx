import { NoAccess, userWithRole } from "@/components/admin/AdminFrame";
import { AgentTokenForm } from "@/components/admin/AgentTokenForm";
import { Card, TABLE_HEAD, PageHeader } from "@/components/ui";
import { formatMoney } from "@/lib/format";
import { t } from "@/lib/i18n";
import { listApiTokens } from "@/lib/services/api-tokens";
import { resolveLocale } from "@/lib/i18n/request";

export const dynamic = "force-dynamic";

export default async function AdminAgentTokensPage() {
  await resolveLocale();
  const user = await userWithRole(["ADMIN"]);
  if (!user) return <NoAccess title={t("agent_tokens.page_title")} who={t("admin.who_admin")} />;
  const agents = (await listApiTokens(user.id, { includeAgents: true })).filter((row) => row.kind === "agent");

  return (
    <div>
      <PageHeader title={t("agent_tokens.page_title")} />
      <AgentTokenForm />
      <Card title={t("agent_tokens.title")}>
        <table className="w-full text-[13px]">
          <thead>
            <tr className={TABLE_HEAD}>
              <th className="px-5 py-3">{t("agent_tokens.col_agent")}</th>
              <th className="px-5 py-3">{t("agent_tokens.col_scopes")}</th>
              <th className="px-5 py-3">{t("agent_tokens.col_auto_approve")}</th>
              <th className="px-5 py-3">{t("common.status")}</th>
            </tr>
          </thead>
          <tbody>
            {agents.map((row) => (
              <tr key={row.id} className="border-t border-gray-100">
                <td className="px-5 py-3 font-medium">{row.agentLabel}</td>
                <td className="px-5 py-3 font-mono text-xs">{row.scopes.join(", ")}</td>
                <td className="px-5 py-3">
                  {row.autoApproveLimitMinor === null || row.autoApproveCurrency === null
                    ? t("agent_tokens.off")
                    : t("agent_tokens.limits_line", {
                        perOrder: formatMoney(row.autoApproveLimitMinor, row.autoApproveCurrency),
                        perDay: formatMoney(row.autoApproveDailyLimitMinor ?? 0, row.autoApproveCurrency),
                      })}
                </td>
                <td className="px-5 py-3">{row.revokedAt ? t("agent_tokens.revoked") : t("agent_tokens.active")}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
    </div>
  );
}
