"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { INPUT } from "@/components/RequisitionLineFields";
import { Card, ErrorNote, BTN_PRIMARY } from "@/components/ui";
import { postJson } from "@/lib/client-api";
import { currencySymbol, toMinorUnits } from "@/lib/format";
import { t } from "@/lib/i18n";

interface Props {
  rfqId: string;
  currency: string;
  suppliers: { id: string; name: string }[];
  lines: { id: string; description: string }[];
}

const LABEL = "block text-xs font-medium text-gray-700";

export function QuoteForm({ rfqId, currency, suppliers, lines }: Props) {
  const router = useRouter();
  const [supplierId, setSupplierId] = useState("");
  const [prices, setPrices] = useState<Record<string, string>>({});
  const [validUntil, setValidUntil] = useState("");
  const [leadTime, setLeadTime] = useState("");
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const filled = lines.filter((l) => prices[l.id]?.trim());
    const result = await postJson(`/api/v1/rfqs/${rfqId}/quotes`, {
      supplierId,
      validUntil: validUntil || null,
      leadTimeDays: leadTime ? Number(leadTime) : null,
      notes: notes || null,
      prices: filled.map((l) => ({ rfqLineId: l.id, unitPriceMinor: toMinorUnits(parseFloat(prices[l.id]), currency) })),
    });
    setBusy(false);
    if (!result.ok) return setError(result.message);
    setPrices({});
    setValidUntil("");
    setLeadTime("");
    setNotes("");
    router.refresh();
  }

  return (
    <Card title={t("sourcing.enter_quote")}>
      <form onSubmit={submit} className="space-y-4 p-5">
        <label className={LABEL}>
          {t("sourcing.quote_supplier")}
          <select required value={supplierId} onChange={(e) => setSupplierId(e.target.value)} className={INPUT}>
            <option value="">{t("common.select")}</option>
            {suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        </label>
        <div className="grid grid-cols-2 gap-4">
          {lines.map((l) => (
            <label key={l.id} className={LABEL}>
              {t("sourcing.quote_price_for", { item: l.description, symbol: currencySymbol(currency) })}
              <input type="number" step="0.01" min="0" value={prices[l.id] ?? ""} onChange={(e) => setPrices((p) => ({ ...p, [l.id]: e.target.value }))} className={INPUT} placeholder={t("sourcing.price_placeholder")} />
            </label>
          ))}
        </div>
        <div className="grid grid-cols-2 gap-4">
          <label className={LABEL}>
            {t("sourcing.quote_valid_until")}
            <input type="date" value={validUntil} onChange={(e) => setValidUntil(e.target.value)} className={INPUT} />
          </label>
          <label className={LABEL}>
            {t("sourcing.quote_lead_time")}
            <input type="number" min="0" value={leadTime} onChange={(e) => setLeadTime(e.target.value)} className={INPUT} />
          </label>
        </div>
        <label className={LABEL}>
          {t("sourcing.quote_notes")}
          <textarea rows={2} maxLength={2000} value={notes} onChange={(e) => setNotes(e.target.value)} className={INPUT} />
        </label>
        <p className="text-xs text-gray-500">{t("sourcing.replace_hint")}</p>
        <ErrorNote message={error} />
        <button type="submit" disabled={busy} className={BTN_PRIMARY}>
          {busy ? t("sourcing.saving") : t("sourcing.save_quote")}
        </button>
      </form>
    </Card>
  );
}
