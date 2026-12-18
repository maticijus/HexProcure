"use client";

import { useEffect, useState } from "react";
import { INPUT } from "@/components/RequisitionLineFields";
import { ErrorNote } from "@/components/ui";
import { applyImportedCreditLines, prefillCreditLines, toMajor } from "@/lib/invoice-draft";
import type { getInvoice } from "@/lib/services/reads";
import { t } from "@/lib/i18n";
import { CreditNoteForm } from "./CreditNoteForm";
import type { Imported } from "./EInvoiceImport";

export interface CreditableInvoice { id: string; number: string; supplierId: string; supplier: string }

type Invoice = Awaited<ReturnType<typeof getInvoice>>;

interface Props {
  invoices: CreditableInvoice[];
  imported: Imported;
  onSaved: (id: string) => void;
}

export function ImportedCreditNote({ invoices, imported: { draft, proposals }, onSaved }: Props) {
  const [chosen, setChosen] = useState(proposals.creditedInvoiceId ?? "");
  const [loaded, setLoaded] = useState<{ id: string; invoice: Invoice | null } | null>(null);

  useEffect(() => {
    if (!chosen) return;
    let stale = false;
    fetch(`/api/v1/invoices/${chosen}`)
      .then((res) => (res.ok ? (res.json() as Promise<Invoice>) : null))
      .catch(() => null)
      .then((invoice) => {
        if (!stale) setLoaded({ id: chosen, invoice });
      });
    return () => {
      stale = true;
    };
  }, [chosen]);

  const options = invoices.filter((i) => !proposals.supplierId || i.supplierId === proposals.supplierId);
  // The list holds the newest invoices only; a proposal older than that still needs its own entry.
  const unlisted = proposals.creditedInvoiceId && !options.some((i) => i.id === proposals.creditedInvoiceId);
  const current = loaded?.id === chosen ? loaded : null;
  const invoice = current?.invoice;
  const applied =
    invoice && invoice.currency === draft.currency
      ? applyImportedCreditLines(prefillCreditLines(invoice.lines, invoice.currency), draft.lines, invoice.currency)
      : null;

  return (
    <div className="space-y-4">
      <label className="block text-xs font-medium text-gray-700">
        {t("invoices.einvoice_credit_select")}
        <select required value={chosen} onChange={(e) => setChosen(e.target.value)} className={INPUT}>
          <option value="">{t("invoices.einvoice_credit_choose")}</option>
          {unlisted && <option value={proposals.creditedInvoiceId!}>{draft.creditedInvoiceNumber}</option>}
          {options.map((i) => <option key={i.id} value={i.id}>{`${i.number} (${i.supplier})`}</option>)}
        </select>
      </label>
      {!chosen && draft.creditedInvoiceNumber && (
        <p className="text-[13px]">{t("invoices.einvoice_credit_reference", { number: draft.creditedInvoiceNumber })}</p>
      )}
      {current && !invoice && <ErrorNote message={t("invoices.einvoice_credit_load_failed")} />}
      {invoice && !applied && (
        <ErrorNote message={t("invoices.einvoice_credit_currency", { currency: invoice.currency, fileCurrency: draft.currency })} />
      )}
      {invoice && applied && (
        <>
          {applied.unmatched > 0 && (
            <p className="rounded-lg bg-amber-50 text-amber-800 text-[13px] px-3 py-2">
              {t("invoices.einvoice_unmatched", { count: applied.unmatched })}
            </p>
          )}
          {applied.priceDiffers > 0 && (
            <p className="rounded-lg bg-amber-50 text-amber-800 text-[13px] px-3 py-2">
              {t(applied.priceDiffers === 1 ? "invoices.einvoice_price_differs_one" : "invoices.einvoice_price_differs_other", { count: applied.priceDiffers })}
            </p>
          )}
          <CreditNoteForm
            key={invoice.id}
            creditedInvoiceId={invoice.id}
            creditedNumber={invoice.number}
            supplierId={invoice.supplierId}
            supplier={invoice.supplier}
            currency={invoice.currency}
            prefill={applied.lines}
            initial={{
              number: draft.number,
              issueDate: draft.issueDate ?? "",
              statedTax: draft.statedTaxMinor === null ? "" : toMajor(draft.statedTaxMinor, draft.currency),
            }}
            onSaved={onSaved}
          />
        </>
      )}
    </div>
  );
}
