import Link from "next/link";
import { ContractLink, ContractStatusPill, NoticeBy } from "@/components/ContractBits";
import { contractView } from "@/domain/contracts";
import { getCurrentUser } from "@/lib/session";
import { contractAlertDays, expiringContracts } from "@/lib/services/contracts";
import { t } from "@/lib/i18n";

const MAX_ROWS = 5;

export async function ContractsAttentionCard() {
  const user = await getCurrentUser();
  const found = await expiringContracts(contractAlertDays(), undefined, { limit: MAX_ROWS });
  const rows = user ? found.map((c) => contractView(user, c)) : [];
  return (
    <section className="settle flex items-start gap-3.5 rounded-xl border border-gray-100 bg-white p-5 shadow-sm" style={{ animationDelay: "300ms" }}>
      <span aria-hidden className="mt-px inline-flex size-6 shrink-0 items-center justify-center text-[var(--warn-ink)]">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
          <circle cx="12" cy="12" r="9" />
          <polyline points="12 7 12 12 15 14" />
        </svg>
      </span>
      <div className="min-w-0 flex-1">
        <h2 className="m-0 text-sm leading-[18px] font-semibold">{t("contracts.attention_title")}</h2>
        <ul className="mt-1 text-[13px]" data-testid="contracts-attention">
          {rows.map((c) => (
            <li key={c.id} className="flex items-center justify-between gap-4 py-2">
              <div className="min-w-0">
                <ContractLink id={c.id}>{c.number}</ContractLink>
                <span className="ml-2 font-medium">{c.title}</span>
                <div className="text-xs text-gray-500">{c.supplierName}</div>
              </div>
              <div className="flex items-center gap-4">
                <NoticeBy timeline={c} />
                <ContractStatusPill status={c.effectiveStatus} />
              </div>
            </li>
          ))}
          {rows.length === 0 && <li className="py-1 text-xs leading-[17px] text-gray-500">{t("contracts.attention_empty")}</li>}
        </ul>
        <Link href="/contracts" className="text-link mt-2.5">{t("dashboard.view_all")}</Link>
      </div>
    </section>
  );
}
