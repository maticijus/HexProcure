"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { ErrorNote, BTN_PRIMARY } from "@/components/ui";
import { t } from "@/lib/i18n";

export interface ContractAttachment { id: string; filename: string; sizeBytes: number }

const BUTTON = BTN_PRIMARY;

export function ContractAttachments({ contractId, items, canWrite }: { contractId: string; items: ContractAttachment[]; canWrite: boolean }) {
  const router = useRouter();
  const [file, setFile] = useState<File | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function send(call: () => Promise<Response>, after?: () => void) {
    setBusy(true);
    setError(null);
    const res = await call();
    if (res.ok) {
      after?.();
      router.refresh();
    } else {
      const body = await res.json().catch(() => null);
      setError(body?.error?.message ?? t("attachments.upload_failed"));
    }
    setBusy(false);
  }

  const upload = () => {
    if (!file) return;
    const form = new FormData();
    form.append("file", file);
    form.append("entityType", "contract");
    form.append("entityId", contractId);
    return send(() => fetch("/api/v1/attachments", { method: "POST", body: form }), () => setFile(null));
  };
  const remove = (id: string) => {
    if (confirm(t("attachments.confirm_delete"))) return send(() => fetch(`/api/v1/attachments/${id}`, { method: "DELETE" }));
  };

  return (
    <div>
      <ul className="divide-y divide-gray-100 text-[13px]" data-testid="contract-attachments">
        {items.map((a) => (
          <li key={a.id} className="flex items-center justify-between px-5 py-3">
            <a href={`/api/v1/attachments/${a.id}`} className="font-medium text-[var(--brand)] hover:underline">{a.filename}</a>
            {canWrite && <button onClick={() => remove(a.id)} disabled={busy} className="text-[13px] text-gray-500 hover:text-red-600">{t("attachments.delete")}</button>}
          </li>
        ))}
        {items.length === 0 && <li className="px-5 py-6 text-center text-gray-400">{t("contracts.no_attachments")}</li>}
      </ul>
      {canWrite && (
        <form onSubmit={(e) => { e.preventDefault(); upload(); }} className="flex flex-wrap items-center gap-3 border-t border-gray-100 px-5 py-4">
          <input id="contract-file" type="file" required accept=".pdf,.png,.jpeg,.jpg,.webp,.txt,.zip" aria-label={t("attachments.file_pdf_png_jpeg_webp")} onChange={(e) => setFile(e.target.files?.[0] ?? null)} className="text-[13px]" />
          <button type="submit" disabled={busy || !file} className={BUTTON}>{busy ? t("attachments.uploading") : t("attachments.upload")}</button>
          <ErrorNote message={error} />
        </form>
      )}
    </div>
  );
}
