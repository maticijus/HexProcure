"use client";

import { useEffect, useState } from "react";
import { qboStatusLabel } from "@/lib/ui-text";
import { t } from "@/lib/i18n";
import { formatDateValue } from "@/lib/format";

interface QboStatus {
  connected: boolean;
  status: string;
  refreshExpiresAt: string | null;
}

export function QboStatusCard({ isAdmin }: { isAdmin: boolean }) {
  const [status, setStatus] = useState<QboStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [reloadTick, setReloadTick] = useState(0);

  const reload = () => setReloadTick((n) => n + 1);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/v1/integrations/qbo/status")
      .then((r) => (r.ok ? r.json() : { status: "NOT_CONFIGURED" }))
      .then((s) => {
        if (!cancelled) setStatus(s);
      })
      .catch(() => {
        if (!cancelled) {
          setStatus({ connected: false, status: "NOT_CONFIGURED", refreshExpiresAt: null });
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [reloadTick]);

  async function disconnect() {
    if (!confirm(t("qbo.confirm_disconnect"))) return;
    await fetch("/api/v1/integrations/qbo/disconnect", { method: "POST" });
    reload();
  }

  if (loading) return null;

  return (
    <div className="settle flex items-start gap-3.5 rounded-xl border border-gray-100 bg-white p-5 shadow-sm" style={{ animationDelay: "300ms" }}>
      <span aria-hidden className="inline-flex size-10 shrink-0 items-center justify-center rounded-full bg-[#39a2df]">
        <svg width="22" height="24" viewBox="0 0 24 26" fill="none">
          <polygon points="12,1 23,7 23,19 12,25 1,19 1,7" fill="#ffffff" />
        </svg>
      </span>
      <div className="min-w-0 flex-1">
        <h2 className="m-0 text-sm leading-[18px] font-semibold">{t("qbo.quickbooks_online")}</h2>
        <p className="mt-1 text-xs leading-[17px] text-gray-500">
          {status?.connected ? (
            <span className="font-medium text-[var(--ink-primary)]">{t("qbo.connected")}</span>
          ) : (
            qboStatusLabel(status?.status ?? "NEVER_CONNECTED")
          )}
          {status?.connected && status.refreshExpiresAt && (
            <span className="block">{t("qbo.reauth_needed_by", { date: formatDateValue(status.refreshExpiresAt) })}</span>
          )}
        </p>
        {!status?.connected && isAdmin && (
          <a href="/api/v1/integrations/qbo/connect" className="text-link mt-2.5">
            {t("qbo.connect")}
          </a>
        )}
        {status?.connected && isAdmin && (
          <button onClick={disconnect} className="text-link mt-2.5">
            {t("qbo.disconnect")}
          </button>
        )}
      </div>
    </div>
  );
}
