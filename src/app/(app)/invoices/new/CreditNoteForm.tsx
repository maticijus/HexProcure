"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { ErrorNote, BTN_PRIMARY } from "@/components/ui";
import { INPUT } from "@/components/RequisitionLineFields";
import { postJson } from "@/lib/client-api";
import { statedTaxToMinor, taxInputProblem, toCreditPayload, type CreditDraftLine } from "@/lib/invoice-draft";
import { t } from "@/lib/i18n";

const LABEL = "block text-xs font-medium text-gray-700";

interface Props {
  creditedInvoiceId: string;
  creditedNumber: string;
  supplierId: string;
  supplier: string;
  currency: string;
  prefill: CreditDraftLine[];
  initial?: { number: string; issueDate: string; statedTax: string };
  onSaved?: (id: string) => void;
}

export function CreditNoteForm({ creditedInvoiceId, creditedNumber, supplierId, supplier, currency, prefill, initial, onSaved }: Props) {
  const router = useRouter();
  const [number, setNumber] = useState(initial?.number ?? "");
  const [issueDate, setIssueDate] = useState(initial?.issueDate ?? "");
  const [statedTax, setStatedTax] = useState(initial?.statedTax ?? "");
  const [lines, setLines] = useState(prefill);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const setLine = (i: number, patch: Partial<CreditDraftLine>) =>
    setLines((ls) => ls.map((l, j) => (j === i ? { ...l, ...patch } : l)));

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const payload = toCreditPayload(lines, currency);
    if (!payload) return setError(t("invoices.credit_problem"));
    const taxProblem = taxInputProblem(lines, statedTax, currency);
    if (taxProblem) return setError(taxProblem);
    setBusy(true);
    setError(null);
    const result = await postJson<{ id: string }>("/api/v1/invoices", {
      kind: "CREDIT_NOTE",
      creditedInvoiceId,
      supplierId,
      number,
      issueDate: issueDate || null,
      statedTaxMinor: statedTaxToMinor(statedTax, currency),
      lines: payload,
    });
    if (!result.ok) {
      setError(result.message);
      return setBusy(false);
    }
    if (onSaved) return onSaved(result.body.id);
    router.push(`/invoices/${result.body.id}`);
  }

  return (
    <form onSubmit={submit} className="space-y-5 rounded-xl bg-white p-6 shadow-sm border border-gray-100">
      <p className="text-[13px]">
        {t("invoices.credits_invoice")}: <span className="font-medium">{creditedNumber}</span> ({supplier}, {currency})
      </p>
      <label className={LABEL}>
        {t("invoices.credit_note_number")}
        <input required value={number} onChange={(e) => setNumber(e.target.value)} className={INPUT} />
      </label>
      <label className={LABEL}>
        {t("invoices.issue_date_optional")}
        <input type="date" value={issueDate} onChange={(e) => setIssueDate(e.target.value)} className={INPUT} />
      </label>
      <label className={LABEL}>
        {t("invoices.stated_tax_total")}
        <input inputMode="decimal" value={statedTax} onChange={(e) => setStatedTax(e.target.value)} className={INPUT} />
      </label>
      <p className="text-xs text-gray-500">{t("invoices.credit_hint")}</p>
      {lines.map((l, i) => (
        <fieldset key={i} className="grid grid-cols-3 gap-4 rounded-xl border border-gray-100 p-4">
          <legend className="px-1 text-xs font-semibold text-gray-500">
            {l.costCenter ? `${l.description} (${l.costCenter})` : l.description}
          </legend>
          {l.kind === "GOODS" && (
            <label className={LABEL}>
              {t("common.quantity")}
              <input type="number" min={0} step={1} value={l.quantity} onChange={(e) => setLine(i, { quantity: e.target.value })} className={INPUT} />
            </label>
          )}
          <label className={LABEL}>
            {l.kind === "SERVICE" ? t("invoices.amount") : t("invoices.unit_price")}
            <input inputMode="decimal" readOnly={l.kind === "GOODS" && l.poLineId !== null} value={l.unitPrice} onChange={(e) => setLine(i, { unitPrice: e.target.value })} className={INPUT} />
          </label>
          <label className={LABEL}>
            {t("invoices.tax_rate_percent")}
            <input inputMode="decimal" value={l.taxRate} onChange={(e) => setLine(i, { taxRate: e.target.value })} className={INPUT} />
          </label>
        </fieldset>
      ))}
      <ErrorNote message={error} />
      <button type="submit" disabled={busy} className={`${BTN_PRIMARY} w-full`}>
        {t("invoices.save_credit_note")}
      </button>
    </form>
  );
}
