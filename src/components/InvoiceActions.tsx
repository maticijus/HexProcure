"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { ErrorNote, BTN_PRIMARY } from "@/components/ui";
import { postJson } from "@/lib/client-api";
import type { InvoiceActions as Actions } from "@/domain/invoice-approval";
import { t } from "@/lib/i18n";

const BUTTON = BTN_PRIMARY;

export function InvoiceActions({ invoiceId, actions }: { invoiceId: string; actions: Actions }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function run(action: "match" | "approve") {
    setBusy(true);
    setError(null);
    const result = await postJson(`/api/v1/invoices/${invoiceId}/${action}`);
    setBusy(false);
    if (!result.ok) return setError(result.message);
    router.refresh();
  }

  return (
    <div className="flex items-center gap-3">
      {actions.canMatch && <button onClick={() => run("match")} disabled={busy} className={BUTTON}>{t("invoices.match")}</button>}
      {actions.canApprove && <button onClick={() => run("approve")} disabled={busy} className={BUTTON}>{t("invoices.approve_invoice")}</button>}
      <ErrorNote message={error} />
    </div>
  );
}
