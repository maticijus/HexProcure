"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { ErrorNote, BTN_PRIMARY } from "@/components/ui";
import { postJson } from "@/lib/client-api";
import type { InvoiceActions as Actions } from "@/domain/invoice-approval";
import { t } from "@/lib/i18n";

const BUTTON = BTN_PRIMARY;

export function InvoiceActions({ invoiceId, actions, creditNote }: { invoiceId: string; actions: Actions; creditNote: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState("");

  const blockedKey =
    actions.approveBlockedBy !== "ENTERED_BY_ACTOR"
      ? "invoices.approve_blocked_earlier"
      : creditNote
        ? "invoices.approve_blocked_entered_credit_note"
        : "invoices.approve_blocked_entered";

  async function run(action: "match" | "approve" | "reject", body?: unknown) {
    setBusy(true);
    setError(null);
    const result = await postJson(`/api/v1/invoices/${invoiceId}/${action}`, body);
    setBusy(false);
    if (!result.ok) return setError(result.message);
    router.refresh();
  }

  return (
    <div className="flex flex-wrap items-center gap-3">
      {actions.canMatch && <button onClick={() => run("match")} disabled={busy} className={BUTTON}>{t("invoices.match")}</button>}
      {actions.canApprove && <button onClick={() => run("approve")} disabled={busy} className={BUTTON}>{t(creditNote ? "invoices.approve_credit_note" : "invoices.approve_invoice")}</button>}
      {actions.approveBlockedBy && (
        <p data-testid="approve-blocked" className="text-sm text-gray-600">
          {t(blockedKey)}
        </p>
      )}
      {actions.canReject && !rejecting && (
        <button onClick={() => setRejecting(true)} disabled={busy} className={BUTTON} data-testid="reject-open">{t("invoices.reject")}</button>
      )}
      {actions.canReject && rejecting && (
        <div className="flex w-full flex-col gap-2">
          <textarea
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            maxLength={500}
            rows={3}
            aria-label={t("invoices.reject_reason")}
            placeholder={t("invoices.reject_reason")}
            data-testid="reject-reason"
            className="w-full rounded border border-gray-300 p-2 text-sm"
          />
          <div className="flex gap-3">
            <button onClick={() => run("reject", { reason })} disabled={busy || reason.trim().length === 0} className={BUTTON} data-testid="reject-confirm">{t("invoices.reject_confirm")}</button>
            <button onClick={() => { setRejecting(false); setReason(""); }} disabled={busy} className="text-sm underline">{t("invoices.reject_cancel")}</button>
          </div>
        </div>
      )}
      <ErrorNote message={error} />
    </div>
  );
}
