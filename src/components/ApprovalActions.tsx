"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { t } from "@/lib/i18n";
import { BTN_DANGER, BTN_PRIMARY } from "@/components/ui";

export function ApprovalActions({ approvalId }: { approvalId: string }) {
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
      <button
        disabled={busy}
        onClick={() => decide("approve")}
        className={BTN_PRIMARY}
      >
        {t("approvals.approve")}
      </button>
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
