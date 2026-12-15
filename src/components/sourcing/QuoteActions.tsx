"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { INPUT } from "@/components/RequisitionLineFields";
import { ErrorNote, BTN_PRIMARY, BTN_SECONDARY } from "@/components/ui";
import { postJson } from "@/lib/client-api";
import { t } from "@/lib/i18n";
import { formatDateValue } from "@/lib/format";

interface Props {
  rfqId: string;
  quoteId: string;
  supplier: string;
  canAward: boolean;
  canWithdraw: boolean;
  costCenters: { id: string; name: string }[] | null;
  expiredOn: string | null;
}

const PRIMARY = BTN_PRIMARY;
const SECONDARY = BTN_SECONDARY;

export function QuoteActions({ rfqId, quoteId, supplier, canAward, canWithdraw, costCenters, expiredOn }: Props) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [costCenterId, setCostCenterId] = useState("");
  const [confirming, setConfirming] = useState(false);

  async function award() {
    setBusy(true);
    setError(null);
    const result = await postJson<{ requisitionId: string }>(`/api/v1/rfqs/${rfqId}/award`, { quoteId, costCenterId: costCenterId || undefined, confirmExpired: confirming || undefined });
    if (!result.ok) {
      setBusy(false);
      return setError(result.message);
    }
    router.push(`/requisitions/${result.body.requisitionId}`);
    router.refresh();
  }

  async function withdraw() {
    setBusy(true);
    setError(null);
    const result = await postJson(`/api/v1/rfqs/${rfqId}/quotes/${quoteId}/withdraw`);
    setBusy(false);
    if (!result.ok) return setError(result.message);
    router.refresh();
  }

  return (
    <div className="space-y-2">
      {canAward && costCenters && (
        <label className="block text-xs font-medium text-gray-700">
          {t("sourcing.award_cost_center")}
          <select value={costCenterId} onChange={(e) => setCostCenterId(e.target.value)} className={INPUT}>
            <option value="">{t("common.select")}</option>
            {costCenters.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </label>
      )}
      <div className="flex flex-wrap gap-2">
        {canAward && (
          <button onClick={expiredOn && !confirming ? () => setConfirming(true) : award} disabled={busy || (costCenters !== null && !costCenterId)} className={PRIMARY}>
            {confirming ? t("sourcing.confirm_award", { supplier }) : t("sourcing.award", { supplier })}
          </button>
        )}
        {canWithdraw && <button onClick={withdraw} disabled={busy} className={SECONDARY}>{t("sourcing.withdraw", { supplier })}</button>}
      </div>
      {confirming && expiredOn && (
        <p role="alert" className="text-xs font-semibold text-amber-800">
          {t("sourcing.expired_confirm", { date: formatDateValue(expiredOn) })}{" "}
          <button type="button" onClick={() => setConfirming(false)} className="underline">{t("sourcing.keep_open")}</button>
        </p>
      )}
      <ErrorNote message={error} />
    </div>
  );
}
