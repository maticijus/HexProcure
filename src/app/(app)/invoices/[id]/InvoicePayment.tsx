"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { ErrorNote, BTN_PRIMARY, BTN_SECONDARY, INPUT } from "@/components/ui";
import { sendJson } from "@/lib/client-api";
import { t } from "@/lib/i18n";

const LABEL = "block text-xs font-medium text-gray-700";

interface Props {
  invoiceId: string;
  approved: boolean;
  paid: boolean;
  issueDate: string | null;
  dueDate: string | null;
  paymentTermsDays: number | null;
  today: string;
}

/** Terms form, "Mark paid" and "Undo payment". Shown to FINANCE and ADMIN only; the API enforces the same. */
export function InvoicePayment({ invoiceId, approved, paid, issueDate, dueDate, paymentTermsDays, today }: Props) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [issue, setIssue] = useState(issueDate ?? "");
  const [due, setDue] = useState(dueDate ?? "");
  const [dueTouched, setDueTouched] = useState(false);
  const [terms, setTerms] = useState(paymentTermsDays === null ? "" : String(paymentTermsDays));
  const [paidOn, setPaidOn] = useState(today);

  async function run(call: () => Promise<{ ok: true } | { ok: false; message: string }>) {
    setBusy(true);
    setError(null);
    const result = await call();
    setBusy(false);
    if (!result.ok) return setError(result.message);
    router.refresh();
  }

  const saveTerms = (e: React.FormEvent) => {
    e.preventDefault();
    // Only changed fields are sent. A due date left alone is never overwritten, and a changed
    // issue date or terms without a touched due date makes the server recompute it.
    const body = {
      ...(issue !== (issueDate ?? "") ? { issueDate: issue || null } : {}),
      ...(terms !== (paymentTermsDays === null ? "" : String(paymentTermsDays)) ? { paymentTermsDays: terms === "" ? null : Number(terms) } : {}),
      ...(dueTouched && due !== (dueDate ?? "") ? { dueDate: due || null } : {}),
    };
    if (Object.keys(body).length === 0) return;
    return run(() => sendJson("PATCH", `/api/v1/invoices/${invoiceId}`, body));
  };

  const markPaid = () => run(() => sendJson("POST", `/api/v1/invoices/${invoiceId}/payment`, { paidOn }));

  const undo = () =>
    run(async () => {
      const res = await fetch(`/api/v1/invoices/${invoiceId}/payment`, { method: "DELETE" });
      if (res.ok) return { ok: true };
      const body = await res.json().catch(() => null);
      return { ok: false, message: body?.error?.message ?? t("common.request_failed", { status: res.status }) };
    });

  return (
    <div className="space-y-4 p-5">
      {!paid && (
        <form onSubmit={saveTerms} className="grid grid-cols-1 gap-4 md:grid-cols-4 items-end" data-testid="terms-form">
          <label className={LABEL}>
            {t("invoices.issue_date")}
            <input type="date" value={issue} onChange={(e) => setIssue(e.target.value)} className={INPUT} />
          </label>
          <label className={LABEL}>
            {t("invoices.payment_terms_days")}
            <input type="number" min={0} max={365} step={1} value={terms} onChange={(e) => setTerms(e.target.value)} className={INPUT} />
          </label>
          <label className={LABEL}>
            {t("invoices.due_date")}
            <input type="date" value={due} onChange={(e) => { setDue(e.target.value); setDueTouched(true); }} className={INPUT} />
          </label>
          <button type="submit" disabled={busy} className={BTN_SECONDARY}>{t("invoices.save_terms")}</button>
        </form>
      )}
      {!paid && approved && (
        <div className="flex items-end gap-3">
          <label className={LABEL}>
            {t("invoices.payment_date")}
            <input type="date" required max={today} value={paidOn} onChange={(e) => setPaidOn(e.target.value)} className={INPUT} data-testid="paid-on-input" />
          </label>
          <button type="button" onClick={markPaid} disabled={busy || !paidOn} className={BTN_PRIMARY}>{t("invoices.mark_paid")}</button>
        </div>
      )}
      {paid && <button type="button" onClick={undo} disabled={busy} className={BTN_SECONDARY}>{t("invoices.undo_payment")}</button>}
      <ErrorNote message={error} />
    </div>
  );
}
