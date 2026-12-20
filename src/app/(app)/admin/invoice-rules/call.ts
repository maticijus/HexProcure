import { t } from "@/lib/i18n";

export type CallResult = { ok: true } | { ok: false; status: number; message: string };

/** Browser-side write to the invoice rule routes. Status is kept: 404 and 409 mean a stale page. */
export async function call(method: "POST" | "PATCH" | "DELETE", path: string, payload?: unknown): Promise<CallResult> {
  const res = await fetch(path, {
    method,
    headers: { "content-type": "application/json" },
    body: payload === undefined ? undefined : JSON.stringify(payload),
  });
  if (res.ok) return { ok: true };
  const body = await res.json().catch(() => null);
  return { ok: false, status: res.status, message: body?.error?.message ?? t("common.request_failed", { status: res.status }) };
}

export const isStale = (r: CallResult) => !r.ok && (r.status === 404 || r.status === 409);
