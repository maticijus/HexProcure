"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { t } from "@/lib/i18n";
import { BTN_DANGER, BTN_PRIMARY } from "@/components/ui";

export function ApprovalActions({ approvalId, canApprove = true }: { approvalId: string; canApprove?: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);

  async function decide(decision: "approve" | "reject") {
    setBusy(true);
    await fetch(`/api/v1/approvals/${approvalId}/decide`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ decision }),
    });
    router.refresh();
    setBusy(false);
  }

  return (
    <div className="flex gap-2">
      {canApprove ? (
        <button
          disabled={busy}
          onClick={() => decide("approve")}
          className={BTN_PRIMARY}
        >
          {t("approvals.approve")}
        </button>
      ) : (
        <span data-testid="own-request-note" className="self-center text-xs text-gray-500">{t("approvals.own_request_note")}</span>
      )}
      <button
        disabled={busy}
        onClick={() => decide("reject")}
        className={BTN_DANGER}
      >
        {t("approvals.reject")}
      </button>
    </div>
  );
}
