"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { enumLabel, t, type PlainKey } from "@/lib/i18n";
import { BTN_PRIMARY, PageHeader } from "@/components/ui";

interface AttachmentRow {
  id: string;
  entityType: string;
  entityId: string;
  filename: string;
  sizeBytes: number;
}

interface EntityRow {
  id: string;
  status?: string;
  number?: string;
  title?: string;
}

function entityLabel(type: string, e: EntityRow): string {
  const id = e.id.slice(0, 8);
  const status = enumLabel("status", e.status ?? "");
  if (type === "requisition") return t("attachments.entity_requisition", { id, status });
  if (type === "purchase_order") return t("attachments.entity_po", { id, status });
  if (type === "contract") return t("attachments.entity_contract", { number: e.number ?? "", title: e.title ?? "" });
  return t("attachments.entity_invoice", { number: e.number ?? "" });
}

const ENTITY_TYPES: { value: string; label: PlainKey }[] = [
  { value: "requisition", label: "attachments.type_requisition" },
  { value: "purchase_order", label: "attachments.type_purchase_order" },
  { value: "invoice", label: "attachments.type_invoice" },
  { value: "contract", label: "attachments.type_contract" },
];

export default function AttachmentsPage() {
  const router = useRouter();
  const [rows, setRows] = useState<AttachmentRow[]>([]);
  const [entityType, setEntityType] = useState("requisition");
  const [entities, setEntities] = useState<{ id: string; label: string }[]>([]);
  const [entityId, setEntityId] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [listTick, setListTick] = useState(0);
  const reloadList = () => setListTick((n) => n + 1);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/v1/attachments")
      .then((r) => r.json())
      .then((d) => {
        if (!cancelled) setRows(d.attachments ?? []);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [listTick]);

  const loadEntities = useCallback((type: string) => {
    if (!type) return;
    fetch(`/api/v1/meta/entities?type=${type}`)
      .then((r) => r.json())
      .then((d) => setEntities((d.entities ?? []).map((e: EntityRow) => ({ id: e.id, label: entityLabel(type, e) }))))
      .catch(() => setEntities([]));
  }, []);

  useEffect(() => {
    loadEntities(entityType);
  }, [entityType, loadEntities]);

  async function upload() {
    if (!file || !entityId) return;
    setBusy(true);
    setMessage(null);
    const form = new FormData();
    form.append("file", file);
    form.append("entityType", entityType);
    form.append("entityId", entityId);
    const res = await fetch("/api/v1/attachments", { method: "POST", body: form });
    if (res.ok) {
      setMessage(t("attachments.uploaded"));
      setFile(null);
      const input = document.getElementById("file-input") as HTMLInputElement | null;
      if (input) input.value = "";
      reloadList();
      router.refresh();
    } else {
      const d = await res.json().catch(() => null);
      setMessage(d?.error?.message ?? t("attachments.upload_failed"));
    }
    setBusy(false);
  }

  async function remove(id: string) {
    if (!confirm(t("attachments.confirm_delete"))) return;
    const res = await fetch(`/api/v1/attachments/${id}`, { method: "DELETE" });
    if (res.ok) reloadList();
    else setMessage(t("attachments.delete_failed"));
  }

  const inputCls =
    "w-full rounded-lg border border-[#8c8c8c] bg-white px-3 py-1.5 min-h-9 text-[13px]";

  return (
    <div className="max-w-2xl">
      <PageHeader title={t("attachments.attachments")} />

      <form
        onSubmit={(e) => {
          e.preventDefault();
          upload();
        }}
        className="rounded-xl bg-white p-5 shadow-sm border border-gray-100 space-y-4 mb-8"
      >
        <div className="grid grid-cols-2 gap-4">
          <label className="block text-xs font-medium text-gray-700">
            {t("attachments.document_type")}
            <select
              value={entityType}
              onChange={(e) => {
                setEntityId("");
                setEntityType(e.target.value);
              }}
              className={`mt-1 ${inputCls}`}
            >
              {ENTITY_TYPES.map((et) => (
                <option key={et.value} value={et.value}>{t(et.label)}</option>
              ))}
            </select>
          </label>
          <label className="block text-xs font-medium text-gray-700">
            {t("attachments.attach_to")}
            <select required value={entityId} onChange={(e) => setEntityId(e.target.value)} className={`mt-1 ${inputCls}`}>
              <option value="">{t("common.select")}</option>
              {entities.map((e) => (
                <option key={e.id} value={e.id}>{e.label}</option>
              ))}
            </select>
          </label>
        </div>
        <label className="block text-xs font-medium text-gray-700">
          {t("attachments.file_pdf_png_jpeg_webp")}
          <input
            id="file-input"
            type="file"
            required
            accept=".pdf,.png,.jpeg,.jpg,.webp,.txt,.zip"
            onChange={(e) => setFile(e.target.files?.[0] ?? null)}
            className={`mt-1 w-full text-[13px] ${inputCls}`}
          />
        </label>
        {message && <p className="text-[13px] text-gray-600">{message}</p>}
        <button
          type="submit"
          disabled={busy}
          className={BTN_PRIMARY}
        >
          {busy ? t("attachments.uploading") : t("attachments.upload")}
        </button>
      </form>

      <h2 className="text-sm font-semibold mb-3">{t("attachments.recent_attachments")}</h2>
      <div className="rounded-xl bg-white shadow-sm border border-gray-100 divide-y divide-gray-100">
        {rows.map((r) => (
          <div key={r.id} className="flex items-center justify-between px-5 py-3">
            <div>
              <a href={`/api/v1/attachments/${r.id}`} className="text-[13px] font-medium hover:text-[var(--brand)]">
                {r.filename}
              </a>
              <div className="text-xs text-gray-400">
                {t("attachments.meta_line", { type: enumLabel("entity", r.entityType), size: (r.sizeBytes / 1024).toFixed(1) })}
              </div>
            </div>
            <button onClick={() => remove(r.id)} className="text-xs text-red-600 hover:underline">
              {t("attachments.delete")}
            </button>
          </div>
        ))}
        {rows.length === 0 && (
          <p className="px-5 py-6 text-center text-[13px] text-gray-400">{t("attachments.no_attachments_yet")}</p>
        )}
      </div>
    </div>
  );
}
