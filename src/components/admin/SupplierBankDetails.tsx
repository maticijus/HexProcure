"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { INPUT } from "@/components/RequisitionLineFields";
import { ErrorNote, BTN_PRIMARY } from "@/components/ui";
import { postJson } from "@/lib/client-api";
import { t } from "@/lib/i18n";

export interface BankDetailsView {
  iban: string;
  changedById: string;
  confirmed: boolean;
  changedByName: string;
  changedAt: string;
}

/** The IBAN is plain text on this form for FINANCE and ADMIN only; the confirm button sends the stored value that was shown. */
export function SupplierBankDetails({ supplierId, details, canConfirm }: { supplierId: string; details: BankDetailsView | null; canConfirm: boolean }) {
  const router = useRouter();
  const [iban, setIban] = useState(details?.iban ?? "");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const path = `/api/v1/suppliers/${supplierId}/bank-details`;

  async function finish(res: Response) {
    setBusy(false);
    if (!res.ok) {
      const body = await res.json().catch(() => null);
      setError(body?.error?.message ?? t("common.request_failed", { status: res.status }));
      return;
    }
    router.refresh();
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    await finish(await fetch(path, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ iban }) }));
  }

  async function confirm() {
    if (!details) return;
    setBusy(true);
    setError(null);
    const result = await postJson(`${path}/confirm`, { iban: details.iban });
    setBusy(false);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    router.refresh();
  }

  return (
    <form onSubmit={save} className="space-y-4 rounded-xl bg-white p-6 shadow-sm border border-gray-100 mb-6">
      <h2 className="text-sm font-semibold">{t("admin.bank_details")}</h2>
      <label className="block text-xs font-medium text-gray-700">
        {t("admin.iban")}
        <input value={iban} onChange={(e) => setIban(e.target.value)} autoComplete="off" className={INPUT} />
      </label>
      {details ? (
        <p className="text-[13px] text-gray-600">
          <span data-testid="bank-status" className="font-semibold">{details.confirmed ? t("admin.bank_confirmed") : t("admin.bank_unconfirmed")}</span>
          {" · "}
          {t("admin.bank_changed_by", { name: details.changedByName, at: details.changedAt })}
        </p>
      ) : (
        <p className="text-[13px] text-gray-500">{t("admin.bank_none")}</p>
      )}
      <ErrorNote message={error} />
      <div className="flex items-center gap-4">
        <button type="submit" disabled={busy} className={BTN_PRIMARY}>{t("admin.save_bank_details")}</button>
        {canConfirm && details && !details.confirmed && (
          <button type="button" disabled={busy} onClick={confirm} className="text-[13px] font-semibold text-[var(--brand)] hover:underline">
            {t("admin.confirm_bank_details")}
          </button>
        )}
      </div>
    </form>
  );
}
