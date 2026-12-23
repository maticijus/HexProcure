"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { ErrorNote } from "@/components/ui";
import { t } from "@/lib/i18n";
import { tRich } from "@/lib/i18n/rich";

interface ImportResult {
  created: number;
  updated: number;
  skipped: number;
  errors: { row: number; message: string }[];
}

export function CsvUpload({ path, header }: { path: string; header: string }) {
  const router = useRouter();
  const [result, setResult] = useState<ImportResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function upload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setBusy(true);
    setError(null);
    setResult(null);
    const res = await fetch(path, { method: "POST", headers: { "content-type": "text/csv" }, body: await file.text() });
    const body = await res.json().catch(() => null);
    setBusy(false);
    e.target.value = "";
    if (!res.ok) {
      setError(body?.error?.message ?? t("admin.upload_failed", { status: res.status }));
      return;
    }
    setResult(body);
    router.refresh();
  }

  return (
    <div className="rounded-xl bg-white p-6 shadow-sm border border-gray-100 mb-6 space-y-3">
      <h2 className="text-sm font-semibold">{t("admin.import_from_a_csv_file")}</h2>
      <p className="text-[13px] text-gray-500">
        {tRich("admin.csv_help", { header: <code>{header}</code> })}
      </p>
      <input type="file" aria-label={t("admin.import_from_a_csv_file")} accept=".csv,text/csv" onChange={upload} disabled={busy} className="text-[13px]" />
      <ErrorNote message={error} />
      {result && (
        <div className="text-[13px]">
          <p>
            {t("admin.csv_result", { created: result.created, updated: result.updated, skipped: result.skipped })}
          </p>
          {result.errors.length > 0 && (
            <ul className="mt-2 list-disc pl-5 text-red-700">
              {result.errors.map((err) => (
                <li key={err.row}>{t("admin.csv_error_line", { row: err.row, message: err.message })}</li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
