"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { ErrorNote, BTN_PRIMARY, BTN_SECONDARY } from "@/components/ui";
import { INPUT } from "@/components/RequisitionLineFields";
import { postJson } from "@/lib/client-api";
import { statedTaxToMinor, taxInputProblem, toNoOrderPayload, type NoOrderDraftLine } from "@/lib/invoice-draft";
import { t } from "@/lib/i18n";

export interface Option { id: string; name: string }

const LABEL = "block text-xs font-medium text-gray-700";
const EMPTY_LINE: NoOrderDraftLine = { description: "", quantity: "1", unitPrice: "", taxRate: "", costCenterId: "" };

/** The values an imported e-invoice starts the form with. Cost centers are always left to the user. */
export interface InitialNoOrder {
  supplierId: string;
  currency: string;
  issueDate: string;
  dueDate: string | null;
  number: string;
  statedTax: string;
  lines: NoOrderDraftLine[];
}

interface Props {
  suppliers: Option[];
  costCenters: Option[];
  initial?: InitialNoOrder;
  onSaved?: (id: string) => void;
  /** Where the form posts; the resubmit of a rejected invoice posts to its own route. */
  endpoint?: string;
}

export function NoOrderForm({ suppliers, costCenters, initial, onSaved, endpoint = "/api/v1/invoices" }: Props) {
  const router = useRouter();
  const [supplierId, setSupplierId] = useState(initial?.supplierId ?? "");
  const [currency, setCurrency] = useState(initial?.currency ?? "EUR");
  const [issueDate, setIssueDate] = useState(initial?.issueDate ?? "");
  const [number, setNumber] = useState(initial?.number ?? "");
  const [statedTax, setStatedTax] = useState(initial?.statedTax ?? "");
  const [lines, setLines] = useState<(NoOrderDraftLine & { key: number })[]>(() =>
    // A draft without lines still starts with one empty line, which the required fields refuse to save.
    (initial?.lines.length ? initial.lines : [EMPTY_LINE]).map((line, key) => ({ ...line, key })),
  );
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const setLine = (key: number, patch: Partial<NoOrderDraftLine>) =>
    setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  const addLine = () => setLines((ls) => [...ls, { ...EMPTY_LINE, key: Math.max(...ls.map((l) => l.key)) + 1 }]);
  const removeLine = (key: number) => setLines((ls) => ls.filter((l) => l.key !== key));

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const payload = toNoOrderPayload(lines, currency);
    if (!payload) return setError(t("invoices.no_order_problem"));
    const taxProblem = taxInputProblem(lines, statedTax, currency);
    if (taxProblem) return setError(taxProblem);
    setBusy(true);
    setError(null);
    const result = await postJson<{ id: string }>(endpoint, {
      supplierId,
      currency,
      issueDate,
      number,
      statedTaxMinor: statedTaxToMinor(statedTax, currency),
      lines: payload,
      // The create refuses a due date before the issue date, and this form has no due date field.
      ...(initial?.dueDate && initial.dueDate >= issueDate ? { dueDate: initial.dueDate } : {}),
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
      <label className={LABEL}>
        {t("common.supplier")}
        <select required value={supplierId} onChange={(e) => setSupplierId(e.target.value)} className={INPUT}>
          <option value="">{t("invoices.select_supplier")}</option>
          {suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
      </label>
      <div className="grid grid-cols-2 gap-4">
        <label className={LABEL}>
          {t("common.currency")}
          <input required maxLength={3} value={currency} onChange={(e) => setCurrency(e.target.value.toUpperCase())} className={INPUT} />
        </label>
        <label className={LABEL}>
          {t("invoices.issue_date")}
          <input required type="date" value={issueDate} onChange={(e) => setIssueDate(e.target.value)} className={INPUT} />
        </label>
      </div>
      <label className={LABEL}>
        {t("invoices.invoice_number")}
        <input required value={number} onChange={(e) => setNumber(e.target.value)} className={INPUT} />
      </label>
      <label className={LABEL}>
        {t("invoices.stated_tax_total")}
        <input inputMode="decimal" value={statedTax} onChange={(e) => setStatedTax(e.target.value)} className={INPUT} />
      </label>
      {lines.map((l, i) => (
        <fieldset key={l.key} className="grid grid-cols-3 gap-4 rounded-xl border border-gray-100 p-4">
          <legend className="px-1 text-xs font-semibold text-gray-500">{t("invoices.line_n", { number: i + 1 })}</legend>
          <label className={`${LABEL} col-span-3`}>
            {t("common.description")}
            <input required maxLength={500} value={l.description} onChange={(e) => setLine(l.key, { description: e.target.value })} className={INPUT} />
          </label>
          <label className={LABEL}>
            {t("common.quantity")}
            <input required type="number" min={1} step={1} value={l.quantity} onChange={(e) => setLine(l.key, { quantity: e.target.value })} className={INPUT} />
          </label>
          <label className={LABEL}>
            {t("invoices.unit_price")}
            <input required inputMode="decimal" value={l.unitPrice} onChange={(e) => setLine(l.key, { unitPrice: e.target.value })} className={INPUT} />
          </label>
          <label className={LABEL}>
            {t("invoices.tax_rate_percent")}
            <input inputMode="decimal" value={l.taxRate} onChange={(e) => setLine(l.key, { taxRate: e.target.value })} className={INPUT} />
          </label>
          <label className={`${LABEL} col-span-2`}>
            {t("common.cost_center")}
            <select required value={l.costCenterId} onChange={(e) => setLine(l.key, { costCenterId: e.target.value })} className={INPUT}>
              <option value="">{t("invoices.select_cost_center")}</option>
              {costCenters.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </label>
          {lines.length > 1 && (
            <button type="button" onClick={() => removeLine(l.key)} className={`${BTN_SECONDARY} self-end`}>
              {t("invoices.remove_line")}
            </button>
          )}
        </fieldset>
      ))}
      <button type="button" onClick={addLine} className={BTN_SECONDARY}>{t("invoices.add_line")}</button>
      <ErrorNote message={error} />
      <button type="submit" disabled={busy} className={`${BTN_PRIMARY} w-full`}>
        {t("invoices.save_invoice")}
      </button>
    </form>
  );
}
