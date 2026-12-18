"use client";

import { useState } from "react";
import { ErrorNote } from "@/components/ui";
import { INPUT } from "@/components/RequisitionLineFields";
import type { EInvoiceDraft } from "@/domain/einvoice";
import { formatMoney } from "@/lib/format";
import { einvoiceFileProblem, einvoiceFileProblemText } from "@/lib/invoice-upload";
import type { EInvoiceProposals } from "@/lib/services/einvoice-import";
import { t } from "@/lib/i18n";

export interface Imported { file: File; draft: EInvoiceDraft; proposals: EInvoiceProposals }

export function EInvoiceImport({ onImported }: { onImported: (imported: Imported) => void }) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onFile(file: File | undefined) {
    if (!file) return;
    const problem = einvoiceFileProblem(file);
    if (problem) return setError(einvoiceFileProblemText(problem));
    setBusy(true);
    setError(null);
    const form = new FormData();
    form.set("file", file);
    const res = await fetch("/api/v1/invoices/import", { method: "POST", body: form }).catch(() => null);
    const body = await res?.json().catch(() => null);
    setBusy(false);
    if (!res?.ok || !body) {
      return setError(body?.error?.message ?? t("invoices.einvoice_import_failed", { status: res?.status ?? 0 }));
    }
    onImported({ file, draft: body.draft, proposals: body.proposals });
  }

  return (
    <div className="space-y-2 rounded-xl bg-white p-6 shadow-sm border border-gray-100">
      <label className="block text-xs font-medium text-gray-700">
        {t("invoices.import_einvoice")}
        <input
          type="file"
          accept=".xml,application/xml,text/xml"
          disabled={busy}
          onChange={(e) => {
            void onFile(e.target.files?.[0]);
            // So that the same file can be chosen again.
            e.target.value = "";
          }}
          className={INPUT}
        />
      </label>
      <ErrorNote message={error} />
    </div>
  );
}

/** What the file says, shown above the form it fills. Plain text, so no line here doubles a form label. */
export function ImportSummary({ draft, proposals }: Omit<Imported, "file">) {
  const warnings = [...draft.warnings, ...proposals.warnings.map((w) => ({ ...w, line: undefined, value: undefined }))];
  const amount = (minor: number | null) =>
    minor === null ? t("invoices.einvoice_not_stated") : formatMoney(minor, draft.currency);
  const notStated = t("invoices.einvoice_not_stated");
  return (
    <section data-testid="einvoice-summary" className="space-y-2 rounded-xl bg-white p-6 text-[13px] shadow-sm border border-gray-100">
      <h2 className="font-semibold">{t("invoices.einvoice_summary")}</h2>
      <p className="font-medium">{t("invoices.einvoice_nothing_saved")}</p>
      <ul>
        <li>{t("invoices.einvoice_supplier", { name: draft.supplierName ?? notStated })}</li>
        <li>{t("invoices.einvoice_tax_id", { taxId: draft.supplierTaxId ?? notStated })}</li>
        <li>{t("invoices.einvoice_net", { amount: amount(draft.statedNetMinor) })}</li>
        <li>{t("invoices.einvoice_tax", { amount: amount(draft.statedTaxMinor) })}</li>
        <li>{t("invoices.einvoice_gross", { amount: amount(draft.statedGrossMinor) })}</li>
        <li>{t("invoices.einvoice_issue_date", { date: draft.issueDate ?? notStated })}</li>
        <li>{t("invoices.einvoice_due_date", { date: draft.dueDate ?? notStated })}</li>
      </ul>
      {warnings.length > 0 && (
        <ul className="rounded-lg bg-amber-50 text-amber-800 px-3 py-2 list-disc list-inside">
          {warnings.map((w, i) => (
            <li key={i}>{t(`invoices.einvoice_warning_${w.code}`, { line: w.line ?? "", value: w.value ?? "?" })}</li>
          ))}
        </ul>
      )}
    </section>
  );
}
