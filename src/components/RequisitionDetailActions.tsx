"use client";

import Link from "next/link";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { ApprovalActions } from "@/components/ApprovalActions";
import { ErrorNote, BTN_PRIMARY } from "@/components/ui";
import { postJson } from "@/lib/client-api";
import { t } from "@/lib/i18n";

interface Props {
  requisitionId: string;
  canSubmit: boolean;
  canWithdraw: boolean;
  canEdit: boolean;
  canCancel: boolean;
  pendingApprovalId: string | null;
  ownRequest?: boolean;
  canOrder: boolean;
  poId: string | null;
}

const PRIMARY = BTN_PRIMARY;

export function RequisitionDetailActions({ requisitionId, canSubmit, canWithdraw, canEdit, canCancel, pendingApprovalId, ownRequest = false, canOrder, poId }: Props) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function run(path: string, onDone: (body: { purchaseOrderId?: string }) => void) {
    setBusy(true);
    setError(null);
    const result = await postJson<{ purchaseOrderId?: string }>(path);
    setBusy(false);
    if (!result.ok) return setError(result.message);
    onDone(result.body);
  }

  const submit = () => run(`/api/v1/requisitions/${requisitionId}/submit`, () => router.refresh());
  const withdraw = () => run(`/api/v1/requisitions/${requisitionId}/withdraw`, () => router.refresh());
  const cancel = () => {
    if (window.confirm(t("requisitions.confirm_cancel"))) run(`/api/v1/requisitions/${requisitionId}/cancel`, () => router.refresh());
  };
  const order = () =>
    run(`/api/v1/requisitions/${requisitionId}/order`, (b) => router.push(`/purchase-orders/${b.purchaseOrderId}`));

  return (
    <div className="flex flex-wrap items-center gap-3">
      {canSubmit && <button onClick={submit} disabled={busy} className={PRIMARY}>{t("requisitions.submit")}</button>}
      {canWithdraw && <button onClick={withdraw} disabled={busy} className={PRIMARY}>{t("requisitions.withdraw")}</button>}
      {canEdit && <Link href={`/requisitions/${requisitionId}/edit`} className={PRIMARY}>{t("requisitions.edit")}</Link>}
      {canCancel && <button onClick={cancel} disabled={busy} className={PRIMARY}>{t("requisitions.cancel")}</button>}
      {pendingApprovalId && <ApprovalActions approvalId={pendingApprovalId} canApprove={!ownRequest} />}
      {canOrder && !poId && <button onClick={order} disabled={busy} className={PRIMARY}>{t("requisitions.create_purchase_order")}</button>}
      {poId && <Link href={`/purchase-orders/${poId}`} className="text-[13px] text-[var(--brand)] hover:underline">{t("requisitions.view_purchase_order")}</Link>}
      <ErrorNote message={error} />
    </div>
  );
}
