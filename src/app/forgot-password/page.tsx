"use client";

import Link from "next/link";
import { useState } from "react";
import { AuthCard } from "@/app/reset-password/AuthCard";
import { BTN_PRIMARY, INPUT } from "@/components/ui";
import { t } from "@/lib/i18n";

export default function ForgotPasswordPage() {
  const [email, setEmail] = useState("");
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const res = await fetch("/api/v1/auth/password-reset", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email }),
    }).catch(() => null);
    setBusy(false);
    if (res?.ok) setSent(true);
    else {
      const refused = (await res?.json().catch(() => null))?.error; // the demo says why
      setError(refused?.code === "DEMO_MODE" ? refused.message : res?.status === 429 ? t("login.too_many_requests") : t("login.request_failed"));
    }
  }

  return (
    <AuthCard title={t("login.forgot_title")}>
      {sent ? (
        <p data-testid="forgot-sent" className="rounded-lg bg-green-50 text-green-800 text-[13px] px-3 py-2">{t("login.forgot_sent")}</p>
      ) : (
        <form onSubmit={submit} className="space-y-4">
          <p className="text-[13px] text-gray-500">{t("login.forgot_intro")}</p>
          <label className="block">
            <span className="text-xs font-medium text-gray-700">{t("common.email")}</span>
            <input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} className={INPUT} placeholder={t("login.you_company_com")} />
          </label>
          {error && <p data-testid="forgot-error" className="rounded-lg bg-red-50 text-red-700 text-[13px] px-3 py-2">{error}</p>}
          <button type="submit" disabled={busy} className={`${BTN_PRIMARY} w-full`}>{t("login.forgot_send")}</button>
        </form>
      )}
      <p className="mt-6 text-center">
        <Link href="/login" className="text-[13px] font-semibold text-[var(--brand)] hover:underline">{t("login.back_to_login")}</Link>
      </p>
    </AuthCard>
  );
}
