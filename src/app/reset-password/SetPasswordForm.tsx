"use client";

import Link from "next/link";
import { useEffect, useState, useSyncExternalStore } from "react";
import { BTN_PRIMARY, ErrorNote, INPUT } from "@/components/ui";
import { postJson } from "@/lib/client-api";
import { t } from "@/lib/i18n";

const noSubscription = () => () => {};

/** Shared by /reset-password and /accept-invite. The token rides in the URL fragment, so it never
 *  reaches a server log, a Referer header or a query string; once read it is removed from the address
 *  bar so it does not stay in the browser history. */
export function SetPasswordForm({ endpoint, doneText }: { endpoint: string; doneText: string }) {
  const [initialHash] = useState(() => (typeof window === "undefined" ? "" : window.location.hash));
  // false on the server and during hydration, so the first client render matches the server HTML.
  const mounted = useSyncExternalStore(noSubscription, () => true, () => false);
  // undefined until mounted, then the token or null.
  const token = mounted ? new URLSearchParams(initialHash.slice(1)).get("token") : undefined;
  useEffect(() => {
    if (initialHash) window.history.replaceState(null, "", window.location.pathname);
  }, [initialHash]);
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const result = await postJson(endpoint, { token, password });
    setBusy(false);
    if (result.ok) setDone(true);
    else setError(result.message);
  }

  if (done) {
    return (
      <div className="space-y-4">
        <p data-testid="set-password-done" className="rounded-lg bg-green-50 text-green-800 text-[13px] px-3 py-2">{doneText}</p>
        <Link href="/login" className={`${BTN_PRIMARY} w-full`}>{t("login.sign_in")}</Link>
      </div>
    );
  }
  if (token === undefined) return null;
  if (!token) {
    return (
      <div className="space-y-4">
        <ErrorNote message={t("login.link_incomplete")} />
        <Link href="/forgot-password" className="text-[13px] font-semibold text-[var(--brand)] hover:underline">{t("login.forgot_password")}</Link>
      </div>
    );
  }
  return (
    <form onSubmit={submit} className="space-y-4">
      <label className="block">
        <span className="text-xs font-medium text-gray-700">{t("login.new_password")}</span>
        <input
          type="password"
          required
          minLength={8}
          maxLength={200}
          autoComplete="new-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          className={INPUT}
        />
      </label>
      <p className="text-xs text-gray-500">{t("login.new_password_hint")}</p>
      {error && <p data-testid="set-password-error" className="rounded-lg bg-red-50 text-red-700 text-[13px] px-3 py-2">{error}</p>}
      <button type="submit" disabled={busy} className={`${BTN_PRIMARY} w-full`}>{t("login.set_password")}</button>
    </form>
  );
}
