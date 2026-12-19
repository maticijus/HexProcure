"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { ErrorNote, BTN_DANGER } from "@/components/ui";
import { postJson } from "@/lib/client-api";
import { mayVoid, type VoidFacts } from "@/domain/credit-note-void";
import { t } from "@/lib/i18n";

export function CreditNoteVoid({ invoiceId, facts, viewer }: { invoiceId: string; facts: VoidFacts; viewer: { id: string; role: string } }) {
  const router = useRouter();
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!mayVoid(facts, viewer)) return null;

  async function run() {
    setBusy(true);
    setError(null);
    const result = await postJson(`/api/v1/invoices/${invoiceId}/void`, { reason });
    setBusy(false);
    if (!result.ok) return setError(result.message);
    router.refresh();
  }

  return (
    <div className="mb-4 flex items-start gap-3">
      <textarea
        aria-label={t("invoices.void_reason")}
        rows={2}
        maxLength={500}
        value={reason}
        onChange={(e) => setReason(e.target.value)}
        className="w-80 rounded-md border border-gray-100 p-2 text-[13px]"
      />
      <button onClick={run} disabled={busy || reason.trim() === ""} className={BTN_DANGER}>{t("invoices.void_credit_note")}</button>
      <ErrorNote message={error} />
    </div>
  );
}
