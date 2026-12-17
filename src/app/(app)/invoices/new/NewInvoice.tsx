"use client";

import { useState } from "react";
import { InvoiceForm, type PoOption } from "@/components/InvoiceForm";
import { BTN_PRIMARY, BTN_SECONDARY } from "@/components/ui";
import { t } from "@/lib/i18n";
import { NoOrderForm, type Option } from "./NoOrderForm";

// Buttons, not radios: a radio label would also match "Purchase order", the label of the order select.
export function NewInvoice({ pos, suppliers, costCenters }: { pos: PoOption[]; suppliers: Option[]; costCenters: Option[] }) {
  const [withOrder, setWithOrder] = useState(true);
  const choice = (value: boolean, label: string) => (
    <button type="button" aria-pressed={withOrder === value} onClick={() => setWithOrder(value)}
      className={withOrder === value ? BTN_PRIMARY : BTN_SECONDARY}>
      {label}
    </button>
  );
  return (
    <div className="space-y-4">
      <div className="flex gap-2">
        {choice(true, t("invoices.with_po"))}
        {choice(false, t("invoices.without_po"))}
      </div>
      {withOrder ? <InvoiceForm pos={pos} /> : <NoOrderForm suppliers={suppliers} costCenters={costCenters} />}
    </div>
  );
}
