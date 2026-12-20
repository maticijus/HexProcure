"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { InvoiceForm, type PoOption } from "@/components/InvoiceForm";
import { BTN_PRIMARY, BTN_SECONDARY } from "@/components/ui";
import { importedNoOrderLines, toMajor } from "@/lib/invoice-draft";
import { t } from "@/lib/i18n";
import { EInvoiceImport, ImportSummary, type Imported } from "./EInvoiceImport";
import { EInvoiceValidation } from "./EInvoiceValidation";
import { ImportedCreditNote, type CreditableInvoice } from "./ImportedCreditNote";
import { NoOrderForm, type Option } from "./NoOrderForm";

interface Props {
  pos: PoOption[];
  suppliers: Option[];
  costCenters: Option[];
  creditable: CreditableInvoice[];
}

// Buttons, not radios: a radio label would also match "Purchase order", the label of the order select.
export function NewInvoice({ pos, suppliers, costCenters, creditable }: Props) {
  const router = useRouter();
  const [withOrder, setWithOrder] = useState(true);
  const [imported, setImported] = useState<Imported | null>(null);
  const [importCount, setImportCount] = useState(0);
  const [unattached, setUnattached] = useState<string | null>(null);

  const isCredit = imported?.draft.kind === "CREDIT_NOTE";
  const pressed = (value: boolean) => !isCredit && withOrder === value;

  function onImported(next: Imported) {
    setUnattached(null);
    setImported(next);
    setImportCount((n) => n + 1);
    setWithOrder(next.proposals.purchaseOrderId !== null);
  }

  function chooseMode(value: boolean) {
    if (pressed(value)) return;
    setUnattached(null);
    setImported(null);
    setWithOrder(value);
  }

  /** The invoice is saved by now, so a failure here is reported and nothing is retried or rolled back. */
  async function attach(file: File, id: string, container: Imported["source"]["container"]) {
    const form = new FormData();
    // The type follows the bytes the route read: a PDF stays a PDF.
    form.set("file", new File([file], file.name, { type: container === "PDF" ? "application/pdf" : "application/xml" }));
    form.set("entityType", "invoice");
    form.set("entityId", id);
    const res = await fetch("/api/v1/attachments", { method: "POST", body: form }).catch(() => null);
    if (res?.ok) router.push(`/invoices/${id}`);
    else setUnattached(id);
  }

  const choice = (value: boolean, label: string) => (
    <button type="button" aria-pressed={pressed(value)} onClick={() => chooseMode(value)}
      className={pressed(value) ? BTN_PRIMARY : BTN_SECONDARY}>
      {label}
    </button>
  );

  function importedForm(current: Imported) {
    const { file, draft, proposals, source } = current;
    const onSaved = (id: string) => void attach(file, id, source.container);
    const statedTax = draft.statedTaxMinor === null ? "" : toMajor(draft.statedTaxMinor, draft.currency);
    if (draft.kind === "CREDIT_NOTE") {
      return <ImportedCreditNote invoices={creditable} imported={current} onSaved={onSaved} />;
    }
    if (proposals.purchaseOrderId) {
      const { number, issueDate, dueDate, lines } = draft;
      return (
        <InvoiceForm
          pos={pos}
          initial={{ purchaseOrderId: proposals.purchaseOrderId, number, statedTax, issueDate, dueDate, lines }}
          onSaved={onSaved}
        />
      );
    }
    return (
      <NoOrderForm
        suppliers={suppliers}
        costCenters={costCenters}
        initial={{
          supplierId: proposals.supplierId ?? "",
          currency: draft.currency,
          issueDate: draft.issueDate ?? "",
          dueDate: draft.dueDate,
          number: draft.number,
          statedTax,
          lines: importedNoOrderLines(draft.lines, draft.currency),
        }}
        onSaved={onSaved}
      />
    );
  }

  return (
    <div className="space-y-4">
      <EInvoiceImport onImported={onImported} />
      <div className="flex gap-2">
        {choice(true, t("invoices.with_po"))}
        {choice(false, t("invoices.without_po"))}
      </div>
      {imported && !unattached && <ImportSummary draft={imported.draft} proposals={imported.proposals} />}
      {imported && !unattached && <EInvoiceValidation validation={imported.validation} />}
      {unattached ? (
        <p role="alert" className="rounded-lg bg-amber-50 text-amber-800 text-[13px] px-3 py-2">
          {t("invoices.einvoice_not_attached")}{" "}
          <Link href={`/invoices/${unattached}`} className="font-medium underline">{t("invoices.einvoice_open_saved")}</Link>
        </p>
      ) : imported ? (
        <div key={importCount}>{importedForm(imported)}</div>
      ) : withOrder ? (
        <InvoiceForm key="order" pos={pos} />
      ) : (
        <NoOrderForm key="no-order" suppliers={suppliers} costCenters={costCenters} />
      )}
    </div>
  );
}
