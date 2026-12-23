"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { t } from "@/lib/i18n";
import { LocaleSwitch } from "@/components/LocaleSwitch";
import { BrandMark } from "@/components/NavIcons";
import { DemoLogins } from "@/components/Demo";
import { BTN_PRIMARY, INPUT } from "@/components/ui";

export function LoginForm() {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const res = await fetch("/api/v1/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, password }),
    });
    if (res.ok) {
      router.push("/dashboard");
      router.refresh();
    } else {
      const data = await res.json().catch(() => null);
      setError(data?.error?.message ?? t("login.login_failed"));
      setBusy(false);
    }
  }

  return (
    <main className="min-h-screen flex items-center justify-center p-6">
      <div className="settle w-full max-w-[420px] rounded-xl border border-gray-100 bg-white shadow-sm px-6 py-8">
        <div className="mb-8 text-center">
          <BrandMark className="mx-auto mb-3 h-[38px] w-[34px]" />
          <h1 className="text-xl leading-6 font-semibold tracking-[-0.4px]">HexProcure</h1>
          <p className="text-[13px] text-gray-500 mt-1">{t("login.procure_to_pay_for_growing")}</p>
        </div>
        <form onSubmit={submit} className="space-y-4">
          <label className="block">
            <span className="text-xs font-medium text-gray-700">{t("common.email")}</span>
            <input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className={INPUT}
              placeholder={t("login.you_company_com")}
            />
          </label>
          <label className="block">
            <span className="text-xs font-medium text-gray-700">{t("login.password")}</span>
            <input
              type="password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className={INPUT}
              placeholder="••••••••"
            />
          </label>
          {error && (
            <p data-testid="login-error" className="rounded-lg bg-red-50 text-red-700 text-[13px] px-3 py-2">
              {error}
            </p>
          )}
          <button
            type="submit"
            disabled={busy}
            className={`${BTN_PRIMARY} w-full`}
          >
            {busy ? t("login.signing_in") : t("login.sign_in")}
          </button>
          <p className="text-center">
            <Link href="/forgot-password" className="text-[13px] font-semibold text-[var(--brand)] hover:underline">{t("login.forgot_password")}</Link>
          </p>
        </form>
        <DemoLogins />
        <div className="mt-6">
          <LocaleSwitch />
        </div>
      </div>
    </main>
  );
}
