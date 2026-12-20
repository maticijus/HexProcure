"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { ErrorNote, BTN_PRIMARY } from "@/components/ui";
import { INPUT } from "@/components/RequisitionLineFields";
import { invoiceFileProblem, invoiceFileProblemText } from "@/lib/invoice-upload";
import { postJson } from "@/lib/client-api";
import { applyExtracted, applyImportedLines, prefillLines, statedTaxToMinor, taxInputProblem, toInvoicePayload, unmatchedNote, type DraftLine, type ImportedLine, type PoLineOption } from "@/lib/invoice-draft";
import type { ProposedInvoiceLine } from "@/domain/invoice-lines";
import { t } from "@/lib/i18n";

export interface PoOption { id: string; label: string; supplierId: string; currency: string; lines: PoLineOption[] }

interface Extraction {
  draft: { invoiceNumber: string | null; issueDate: string | null };
  lines: ProposedInvoiceLine[];
  linesSource: string;
  warnings?: string[];
}

const LABEL = "block text-xs font-medium text-gray-700";

async function extract(file: File, purchaseOrderId: string): Promise<Extraction> {
  const form = new FormData();
  form.set("file", file);
  if (purchaseOrderId) form.set("purchaseOrderId", purchaseOrderId);
  const res = await fetch("/api/v1/invoices/extract", { method: "POST", body: form });
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new Error(body?.error?.message ?? t("invoices.extraction_failed_status", { status: res.status }));
  return body as Extraction;
}

/** The values an imported e-invoice starts the form with. */
export interface InitialInvoice {
  purchaseOrderId: string;
  number: string;
  statedTax: string;
  issueDate: string | null;
  dueDate: string | null;
  lines: ImportedLine[];
}

interface Props {
  pos: PoOption[];
  initial?: InitialInvoice;
  onSaved?: (id: string) => void;
  /** Where the form posts; the resubmit of a rejected invoice posts to its own route. */
  endpoint?: string;
}

export function InvoiceForm({ pos, initial, onSaved, endpoint = "/api/v1/invoices" }: Props) {
  const router = useRouter();
  const [po, setPo] = useState<PoOption | null>(() => pos.find((p) => p.id === initial?.purchaseOrderId) ?? null);
  const [imported] = useState(() =>
    initial && po ? applyImportedLines(prefillLines(po.lines, po.currency), initial.lines, po.currency) : null,
  );
  const [number, setNumber] = useState(initial?.number ?? "");
  const [statedTax, setStatedTax] = useState(initial?.statedTax ?? "");
  const [lines, setLines] = useState<DraftLine[]>(imported?.lines ?? []);
  const [notes, setNotes] = useState<string[]>(
    imported?.unmatched ? [t("invoices.einvoice_unmatched", { count: imported.unmatched })] : [],
  );
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  function choosePo(id: string) {
    const next = pos.find((p) => p.id === id) ?? null;
    setPo(next);
    setLines(next ? prefillLines(next.lines, next.currency) : []);
    setNotes([]);
  }

  async function onFile(file: File | undefined) {
    if (!file || !po) return setError(file ? t("invoices.choose_po_first") : null);
    const problem = invoiceFileProblem(file);
    if (problem) return setError(invoiceFileProblemText(problem));
    setBusy(true);
    setError(null);
    try {
      const result = await extract(file, po.id);
      if (result.draft.invoiceNumber) setNumber(result.draft.invoiceNumber);
      const fromLlm = result.linesSource === "llm";
      const unmatched = fromLlm ? unmatchedNote(lines, result.lines) : null;
      if (fromLlm) setLines((current) => applyExtracted(current, result.lines, po.currency));
      setNotes([
        t("invoices.lines_source", { source: result.linesSource }),
        ...(unmatched ? [unmatched] : []),
        ...(result.draft.issueDate ? [t("invoices.date_read_from_file", { date: result.draft.issueDate })] : []),
        ...(result.warnings ?? []),
      ]);
    } catch (e) {
      setError(e instanceof Error ? e.message : t("invoices.extraction_failed"));
    }
    setBusy(false);
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!po) return;
    const taxProblem = taxInputProblem(lines, statedTax, po.currency);
    if (taxProblem) return setError(taxProblem);
    const payload = toInvoicePayload(lines, po.currency);
    if (!payload) return setError(t("invoices.amount_problem"));
    setBusy(true);
    setError(null);
    const result = await postJson<{ id: string }>(endpoint, {
      supplierId: po.supplierId,
      purchaseOrderId: po.id,
      number,
      statedTaxMinor: statedTaxToMinor(statedTax, po.currency),
      lines: payload,
      ...(initial ? { issueDate: initial.issueDate, dueDate: initial.dueDate } : {}),
    });
    if (!result.ok) {
      setError(result.message);
      return setBusy(false);
    }
    if (onSaved) return onSaved(result.body.id);
    router.push(`/invoices/${result.body.id}`);
  }

  const setLine = (i: number, patch: Partial<DraftLine>) =>
    setLines((ls) => ls.map((l, j) => (j === i ? { ...l, ...patch } : l)));

  return (
    <form onSubmit={submit} className="space-y-5 rounded-xl bg-white p-6 shadow-sm border border-gray-100">
      <label className={LABEL}>
        {t("invoices.purchase_order")}
        <select required value={po?.id ?? ""} onChange={(e) => choosePo(e.target.value)} className={INPUT}>
          <option value="">{t("invoices.select_purchase_order")}</option>
          {pos.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
        </select>
      </label>
      <label className={LABEL}>
        {t("invoices.invoice_number")}
        <input required value={number} onChange={(e) => setNumber(e.target.value)} className={INPUT} />
      </label>
      <label className={LABEL}>
        {t("invoices.stated_tax_total")}
        <input inputMode="decimal" value={statedTax} onChange={(e) => setStatedTax(e.target.value)} className={INPUT} />
      </label>
      <label className={LABEL}>
        {t("invoices.invoice_file_optional_fills_the")}
        <input type="file" accept="application/pdf,image/*" onChange={(e) => onFile(e.target.files?.[0])} className={INPUT} />
      </label>
      {notes.length > 0 && (
        <ul className="rounded-lg bg-amber-50 text-amber-800 text-[13px] px-3 py-2 list-disc list-inside">
          {notes.map((n) => <li key={n}>{n}</li>)}
        </ul>
      )}
      {lines.map((l, i) => (
        <fieldset key={l.poLineId} className="grid grid-cols-3 gap-4 rounded-xl border border-gray-100 p-4">
          <legend className="px-1 text-xs font-semibold text-gray-500">{l.description}</legend>
          {l.kind === "GOODS" && (
            <label className={LABEL}>
              {t("common.quantity")}
              <input type="number" min={0} value={l.quantity} onChange={(e) => setLine(i, { quantity: e.target.value })} className={INPUT} />
            </label>
          )}
          <label className={LABEL}>
            {l.kind === "SERVICE" ? t("invoices.amount") : t("invoices.unit_price")}
            <input type="number" step="0.01" min="0" value={l.unitPrice} onChange={(e) => setLine(i, { unitPrice: e.target.value })} className={INPUT} />
          </label>
          <label className={LABEL}>
            {t("invoices.tax_rate_percent")}
            <input inputMode="decimal" value={l.taxRate ?? ""} onChange={(e) => setLine(i, { taxRate: e.target.value })} className={INPUT} />
          </label>
        </fieldset>
      ))}
      <ErrorNote message={error} />
      <button type="submit" disabled={busy || !po} className={`${BTN_PRIMARY} w-full`}>
        {t("invoices.save_invoice")}
      </button>
    </form>
  );
}
