"use client";

import Link from "next/link";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { ErrorNote, BTN_DANGER, BTN_PRIMARY, BTN_SECONDARY } from "@/components/ui";
import { postJson } from "@/lib/client-api";
import { t } from "@/lib/i18n";

interface Props {
  contractId: string;
  status: "DRAFT" | "ACTIVE" | "TERMINATED";
  hasEndDate: boolean;
}

const PRIMARY = BTN_PRIMARY;
const SECONDARY = BTN_SECONDARY;
const DANGER = BTN_DANGER;
const FIELD = "rounded-lg border border-[#8c8c8c] bg-white px-3 py-1.5 min-h-9 text-[13px]";

type Panel = "renew" | "terminate" | null;

export function ContractActions({ contractId, status, hasEndDate }: Props) {
  const router = useRouter();
  const [panel, setPanel] = useState<Panel>(null);
  const [endDate, setEndDate] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const base = `/api/v1/contracts/${contractId}`;

  async function run(call: () => Promise<{ ok: boolean; message?: string }>, after: () => void) {
    setBusy(true);
    setError(null);
    const result = await call();
    setBusy(false);
    if (!result.ok) return setError(result.message ?? null);
    setPanel(null);
    after();
  }
  const refresh = () => router.refresh();
  const fail = (r: Awaited<ReturnType<typeof postJson>>) => (r.ok ? { ok: true } : { ok: false, message: r.message });

  const activate = () => run(async () => fail(await postJson(`${base}/activate`)), refresh);
  const renew = () => run(async () => fail(await postJson(`${base}/renew`, { endDate })), refresh);
  const terminate = () => run(async () => fail(await postJson(`${base}/terminate`, { reason })), refresh);
  const remove = () => {
    if (!confirm(t("contracts.confirm_delete"))) return;
    return run(async () => {
      const res = await fetch(base, { method: "DELETE" });
      const body = await res.json().catch(() => null);
      return res.ok ? { ok: true } : { ok: false, message: body?.error?.message };
    }, () => router.push("/contracts"));
  };

  return (
    <div className="space-y-3 mb-6">
      <div className="flex flex-wrap items-center gap-3">
        {status !== "TERMINATED" && <Link href={`/contracts/${contractId}/edit`} className={SECONDARY}>{t("contracts.edit")}</Link>}
        {status === "DRAFT" && <button onClick={activate} disabled={busy} className={PRIMARY}>{t("contracts.activate")}</button>}
        {status === "DRAFT" && <button onClick={remove} disabled={busy} className={DANGER}>{t("contracts.delete_draft")}</button>}
        {status === "ACTIVE" && hasEndDate && <button onClick={() => setPanel("renew")} disabled={busy} className={SECONDARY}>{t("contracts.renew")}</button>}
        {status === "ACTIVE" && <button onClick={() => setPanel("terminate")} disabled={busy} className={DANGER}>{t("contracts.terminate")}</button>}
      </div>
      {panel === "renew" && (
        <form onSubmit={(e) => { e.preventDefault(); renew(); }} className="flex flex-wrap items-end gap-3">
          <label className="text-xs font-medium text-gray-700">
            {t("contracts.new_end_date")}
            <input type="date" required value={endDate} onChange={(e) => setEndDate(e.target.value)} className={`mt-1 block ${FIELD}`} />
          </label>
          <button type="submit" disabled={busy} className={PRIMARY}>{t("contracts.confirm_renew")}</button>
          <button type="button" onClick={() => setPanel(null)} className={SECONDARY}>{t("contracts.cancel")}</button>
        </form>
      )}
      {panel === "terminate" && (
        <form onSubmit={(e) => { e.preventDefault(); terminate(); }} className="flex flex-wrap items-end gap-3">
          <label className="text-xs font-medium text-gray-700">
            {t("contracts.termination_reason")}
            <input required maxLength={1000} value={reason} onChange={(e) => setReason(e.target.value)} className={`mt-1 block w-80 ${FIELD}`} />
          </label>
          <button type="submit" disabled={busy} className={DANGER}>{t("contracts.confirm_terminate")}</button>
          <button type="button" onClick={() => setPanel(null)} className={SECONDARY}>{t("contracts.cancel")}</button>
        </form>
      )}
      <ErrorNote message={error} />
    </div>
  );
}
