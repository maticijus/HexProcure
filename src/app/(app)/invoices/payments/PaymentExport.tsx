"use client";

import { Fragment, useState } from "react";
import { useRouter } from "next/navigation";
import { BTN_DANGER, BTN_PRIMARY, BTN_SECONDARY, ErrorNote, INPUT, TABLE_HEAD } from "@/components/ui";
import { formatDate, formatMoney } from "@/lib/format";
import { t } from "@/lib/i18n";

/** The key is built from a closed set of codes, none of its messages has a placeholder. */
type Plain = "invoices.payments_title";

interface Row {
  id: string;
  number: string;
  supplierName: string;
  currency: string;
  dueDate: string | null;
  openMinor: number;
  bankStatus: "MISSING" | "UNCONFIRMED" | "CONFIRMED";
  rules: string[];
}
interface ItemRow {
  id: string;
  number: string;
  supplierName: string;
  amountMinor: number;
  released: boolean;
  releaseReason: string | null;
}
interface FileRow {
  id: string;
  executionDate: string;
  itemCount: number;
  liveItemCount: number;
  totalMinor: number;
  currency: string;
  state: "LIVE" | "SENT" | "CANCELLED";
  items: ItemRow[];
}

const rule = (r: string) => t(`invoices.payment_rule_${r}` as Plain);

const STATE_KEY = { LIVE: "invoices.payments_state_live", SENT: "invoices.payments_state_sent", CANCELLED: "invoices.payments_state_cancelled" } as const;

function ReleaseForm({ busy, onRelease }: { busy: boolean; onRelease: (reason: string) => void }) {
  const [reason, setReason] = useState("");
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        onRelease(reason);
      }}
      className="flex items-end gap-2"
      data-testid="release-form"
    >
      <label className="text-xs text-gray-700">
        {t("invoices.payments_release_reason")}
        <textarea required maxLength={500} rows={1} value={reason} onChange={(e) => setReason(e.target.value)} className={INPUT} data-testid="release-reason" />
      </label>
      <button type="submit" disabled={busy || reason.trim() === ""} className={BTN_DANGER} data-testid="release-submit">{t("invoices.payments_release")}</button>
    </form>
  );
}

export function PaymentExport({ invoices, files, today, maxDate }: { invoices: Row[]; files: FileRow[]; today: string; maxDate: string }) {
  const router = useRouter();
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [date, setDate] = useState(today);
  const [busy, setBusy] = useState(false);
  const [problems, setProblems] = useState<string[]>([]);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const byId = new Map(invoices.map((i) => [i.id, i]));

  const toggle = (id: string) =>
    setPicked((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  async function call(method: "POST", path: string, body: unknown) {
    setBusy(true);
    setProblems([]);
    setError(null);
    setMessage(null);
    const res = await fetch(path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const json = await res.json().catch(() => null);
    setBusy(false);
    return { res, json };
  }

  async function exportFile(e: React.FormEvent) {
    e.preventDefault();
    const { res, json } = await call("POST", "/api/v1/payment-files", { invoiceIds: [...picked], executionDate: date });
    if (res.ok) {
      setPicked(new Set());
      setMessage(t("invoices.payments_exported"));
      return router.refresh();
    }
    const list = json?.error?.details?.problems as { invoiceId: string; rule: string }[] | undefined;
    if (list) setProblems(list.map((p) => t("invoices.payments_problem", { number: byId.get(p.invoiceId)?.number ?? p.invoiceId, reason: rule(p.rule) })));
    else if (json?.error?.details?.rule) setError(rule(json.error.details.rule));
    else setError(json?.error?.message ?? t("common.request_failed", { status: res.status }));
  }

  async function cancelFile(id: string) {
    if (!confirm(t("invoices.payments_cancel_confirm"))) return;
    const { res, json } = await call("POST", `/api/v1/payment-files/${id}/cancel`, {});
    if (!res.ok) return setError(json?.error?.message ?? t("common.request_failed", { status: res.status }));
    setMessage(t("invoices.payments_cancelled"));
    router.refresh();
  }

  async function markSent(id: string) {
    if (!confirm(t("invoices.payments_mark_sent_confirm"))) return;
    const { res, json } = await call("POST", `/api/v1/payment-files/${id}/sent`, {});
    if (!res.ok) return setError(json?.error?.message ?? t("common.request_failed", { status: res.status }));
    setMessage(t("invoices.payments_marked"));
    router.refresh();
  }

  async function releaseItem(fileId: string, itemId: string, reason: string) {
    if (!confirm(t("invoices.payments_release_confirm"))) return;
    const { res, json } = await call("POST", `/api/v1/payment-files/${fileId}/items/${itemId}/release`, { reason });
    if (!res.ok) return setError(json?.error?.message ?? t("common.request_failed", { status: res.status }));
    setMessage(t("invoices.payments_released"));
    router.refresh();
  }

  return (
    <div className="space-y-6">
      <form onSubmit={exportFile} className="rounded-xl bg-white shadow-sm border border-gray-100 overflow-x-auto" data-testid="export-form">
        <table className="w-full text-[13px]">
          <thead>
            <tr className={TABLE_HEAD}>
              <th className="px-5 py-3"><span className="sr-only">{t("admin.col_select")}</span></th>
              <th className="px-5 py-3">{t("common.supplier")}</th>
              <th className="px-5 py-3">{t("common.number")}</th>
              <th className="px-5 py-3">{t("invoices.due_date")}</th>
              <th className="px-5 py-3">{t("invoices.payments_open_amount")}</th>
              <th className="px-5 py-3">{t("invoices.payments_bank")}</th>
            </tr>
          </thead>
          <tbody>
            {invoices.length === 0 && (
              <tr><td colSpan={6} className="px-5 py-6 text-center text-gray-400">{t("invoices.payments_none")}</td></tr>
            )}
            {invoices.map((i) => (
              <tr key={i.id} className="border-t border-gray-100" data-testid="payable-row" data-number={i.number}>
                <td className="px-5 py-3">
                  {i.rules.length === 0 && <input type="checkbox" checked={picked.has(i.id)} onChange={() => toggle(i.id)} aria-label={i.number} />}
                </td>
                <td className="px-5 py-3">{i.supplierName}</td>
                <td className="px-5 py-3">
                  {i.number}
                  {i.rules.length > 0 && <div className="text-xs text-amber-700">{i.rules.map(rule).join(" ")}</div>}
                </td>
                <td className="px-5 py-3">{i.dueDate ? formatDate(i.dueDate) : ""}</td>
                <td className="px-5 py-3">{formatMoney(i.openMinor, i.currency)}</td>
                <td className="px-5 py-3">{t(`invoices.payments_bank_${i.bankStatus}` as Plain)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="flex flex-wrap items-end gap-3 border-t border-gray-100 p-5">
          <label className="block text-xs font-medium text-gray-700">
            {t("invoices.payments_execution_date")}
            <input type="date" required min={today} max={maxDate} value={date} onChange={(e) => setDate(e.target.value)} className={INPUT} data-testid="execution-date" />
          </label>
          <button type="submit" disabled={busy || picked.size === 0 || !date} className={BTN_PRIMARY}>{t("invoices.payments_export")}</button>
          <span className="text-xs text-gray-500">{t("invoices.payments_selected", { count: picked.size })}</span>
        </div>
        {problems.length > 0 && (
          <ul role="alert" className="border-t border-gray-100 p-5 text-[13px] text-red-700" data-testid="export-problems">
            {problems.map((p) => <li key={p}>{p}</li>)}
          </ul>
        )}
        <div className="px-5 pb-5"><ErrorNote message={error} />{message && <p role="status" className="text-[13px] text-gray-700">{message}</p>}</div>
      </form>

      <div>
        <h2 className="mb-2 text-sm font-medium">{t("invoices.payments_files")}</h2>
        <div className="rounded-xl bg-white shadow-sm border border-gray-100 overflow-x-auto">
          <table className="w-full text-[13px]">
            <thead>
              <tr className={TABLE_HEAD}>
                <th className="px-5 py-3">{t("invoices.payments_execution_date")}</th>
                <th className="px-5 py-3">{t("invoices.payments_count")}</th>
                <th className="px-5 py-3">{t("common.total")}</th>
                <th className="px-5 py-3">{t("common.status")}</th>
                <th className="px-5 py-3"><span className="sr-only">{t("admin.col_actions")}</span></th>
              </tr>
            </thead>
            <tbody>
              {files.length === 0 && <tr><td colSpan={5} className="px-5 py-6 text-center text-gray-400">{t("invoices.payments_files_empty")}</td></tr>}
              {files.map((f) => (
                <Fragment key={f.id}>
                <tr className="border-t border-gray-100" data-testid="file-row">
                  <td className="px-5 py-3">{formatDate(f.executionDate)}</td>
                  <td className="px-5 py-3">{f.itemCount}</td>
                  <td className="px-5 py-3">{formatMoney(f.totalMinor, f.currency)}</td>
                  <td className="px-5 py-3" data-testid="file-state">{t(STATE_KEY[f.state])}</td>
                  <td className="px-5 py-3 space-x-2 text-right">
                    {f.state !== "CANCELLED" && <a href={`/api/v1/payment-files/${f.id}/download`} className={BTN_SECONDARY}>{t("invoices.payments_download")}</a>}
                    {f.state === "LIVE" && <button type="button" onClick={() => markSent(f.id)} disabled={busy} className={BTN_SECONDARY} data-testid="mark-sent">{t("invoices.payments_mark_sent")}</button>}
                    {f.state === "LIVE" && <button type="button" onClick={() => cancelFile(f.id)} disabled={busy} className={BTN_DANGER}>{t("invoices.payments_cancel")}</button>}
                  </td>
                </tr>
                <tr>
                  <td colSpan={5} className="px-5 pb-3">
                    <details data-testid="file-items">
                      <summary className="cursor-pointer text-xs text-gray-600">{t("invoices.payments_items", { live: f.liveItemCount, total: f.itemCount })}</summary>
                      <ul className="mt-2 space-y-2">
                        {f.items.map((i) => (
                          <li key={i.id} className="flex flex-wrap items-center gap-3" data-testid="file-item" data-number={i.number}>
                            <span>{i.supplierName}</span>
                            <span>{i.number}</span>
                            <span>{formatMoney(i.amountMinor, f.currency)}</span>
                            {i.released ? <span className="text-xs text-gray-500">{t("invoices.payments_item_released", { reason: i.releaseReason ?? "" })}</span> : <span className="text-xs text-gray-500">{t("invoices.payments_item_live")}</span>}
                            {f.state === "SENT" && !i.released && <ReleaseForm busy={busy} onRelease={(reason) => releaseItem(f.id, i.id, reason)} />}
                          </li>
                        ))}
                      </ul>
                    </details>
                  </td>
                </tr>
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
