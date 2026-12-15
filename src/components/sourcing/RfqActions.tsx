"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { ErrorNote, BTN_PRIMARY, BTN_SECONDARY } from "@/components/ui";
import { postJson } from "@/lib/client-api";
import { t } from "@/lib/i18n";

interface SendResult {
  emailed: string[];
  notEmailed: { supplier: string }[];
}

interface Props {
  rfqId: string;
  status: string;
  buyer: boolean;
  creator: boolean;
}

const PRIMARY = BTN_PRIMARY;
const SECONDARY = BTN_SECONDARY;

export function RfqActions({ rfqId, status, buyer, creator }: Props) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function run(action: string, onDone?: (body: SendResult) => void) {
    setBusy(true);
    setError(null);
    const result = await postJson<SendResult>(`/api/v1/rfqs/${rfqId}/${action}`);
    setBusy(false);
    if (!result.ok) return setError(result.message);
    onDone?.(result.body);
    router.refresh();
  }

  const send = () =>
    run("send", (r) => {
      const total = r.emailed.length + r.notEmailed.length;
      const missed = r.notEmailed.length ? ` ${t("sourcing.not_emailed", { names: r.notEmailed.map((n) => n.supplier).join(", ") })}` : "";
      setNotice(t("sourcing.sent_result", { emailed: r.emailed.length, total }) + missed);
    });
  const cancel = () => {
    if (confirm(t("sourcing.confirm_cancel"))) void run("cancel");
  };

  const canCancel = status === "DRAFT" ? buyer || creator : buyer && (status === "SENT" || status === "CLOSED");
  return (
    <div className="flex flex-wrap items-center gap-3 mb-6">
      {buyer && status === "DRAFT" && <button onClick={send} disabled={busy} className={PRIMARY}>{t("sourcing.send")}</button>}
      {buyer && status === "SENT" && <button onClick={() => run("close")} disabled={busy} className={SECONDARY}>{t("sourcing.close")}</button>}
      {canCancel && <button onClick={cancel} disabled={busy} className={SECONDARY}>{t("sourcing.cancel")}</button>}
      {notice && <p role="status" className="text-[13px] text-gray-700">{notice}</p>}
      <ErrorNote message={error} />
    </div>
  );
}
