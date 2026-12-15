"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { INPUT } from "@/components/RequisitionLineFields";
import { ErrorNote, BTN_PRIMARY } from "@/components/ui";
import { postJson } from "@/lib/client-api";
import { SUPPORTED_CURRENCIES } from "@/lib/format";
import { t } from "@/lib/i18n";
import { SCOPES } from "@/domain/scopes";
import { currencyDigits, parseMajorAmount } from "@/domain/money";

export function AgentTokenForm() {
  const router = useRouter();
  const [name, setName] = useState("");
  const [agentLabel, setAgentLabel] = useState("");
  const [scopes, setScopes] = useState<string[]>([]);
  const [perOrder, setPerOrder] = useState("");
  const [perDay, setPerDay] = useState("");
  const [currency, setCurrency] = useState("EUR");
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<string | null>(null);

  /** Operators type major units ("500.00"); the API takes integer minor units. */
  function parseLimits(): { limitMinor: number; dailyLimitMinor: number } | null | "invalid" {
    if (perOrder.trim() === "" && perDay.trim() === "") return null;
    if (perOrder.trim() === "" || perDay.trim() === "") return fail(t("agent_tokens.err_both"));
    const one = parseMajorAmount(perOrder, currency);
    const day = parseMajorAmount(perDay, currency);
    if (!one.ok || !day.ok) return fail(t("agent_tokens.err_amount", { digits: String(currencyDigits(currency)) }));
    if (day.minor < one.minor) return fail(t("agent_tokens.err_order"));
    return { limitMinor: one.minor, dailyLimitMinor: day.minor };
  }

  function fail(message: string): "invalid" {
    setError(message);
    return "invalid";
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const limits = parseLimits();
    if (limits === "invalid") return;
    const result = await postJson<{ plaintext: string }>("/api/v1/auth/tokens", {
      name,
      kind: "agent",
      agentLabel,
      scopes,
      autoApprove: limits ? { ...limits, currency } : undefined,
    });
    if (!result.ok) return setError(result.message);
    setCreated(result.body.plaintext);
    router.refresh();
  }

  const toggle = (s: string) => setScopes((cur) => (cur.includes(s) ? cur.filter((x) => x !== s) : [...cur, s]));

  return (
    <form onSubmit={submit} className="space-y-4 rounded-xl bg-white p-6 shadow-sm border border-gray-100 mb-6">
      <h2 className="text-sm font-semibold">{t("agent_tokens.create_title")}</h2>
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="block text-xs font-medium text-gray-700">
          {t("agent_tokens.name")}
          <input required value={name} onChange={(e) => setName(e.target.value)} className={INPUT} />
        </label>
        <label className="block text-xs font-medium text-gray-700">
          {t("agent_tokens.label")}
          <input required value={agentLabel} onChange={(e) => setAgentLabel(e.target.value)} className={INPUT} />
        </label>
      </div>
      <fieldset>
        <legend className="text-xs font-medium text-gray-700">{t("agent_tokens.scopes")}</legend>
        <div className="mt-2 grid gap-1 sm:grid-cols-2">
          {SCOPES.map((s) => (
            <label key={s} className="text-[13px] font-mono">
              <input type="checkbox" checked={scopes.includes(s)} onChange={() => toggle(s)} /> {s}
            </label>
          ))}
        </div>
      </fieldset>
      <fieldset>
        <legend className="text-xs font-medium text-gray-700">{t("agent_tokens.limits")}</legend>
        <div className="mt-2 grid gap-4 sm:grid-cols-3">
          <label className="block text-[13px]">
            {t("agent_tokens.per_order")}
            <span className="flex items-center gap-2"><input inputMode="decimal" placeholder="500.00" value={perOrder} onChange={(e) => setPerOrder(e.target.value)} className={INPUT} /><span className="font-mono text-xs">{currency}</span></span>
          </label>
          <label className="block text-[13px]">
            {t("agent_tokens.per_day")}
            <span className="flex items-center gap-2"><input inputMode="decimal" placeholder="1000.00" value={perDay} onChange={(e) => setPerDay(e.target.value)} className={INPUT} /><span className="font-mono text-xs">{currency}</span></span>
          </label>
          <label className="block text-[13px]">
            {t("agent_tokens.currency")}
            <select value={currency} onChange={(e) => setCurrency(e.target.value)} className={INPUT}>
              {SUPPORTED_CURRENCIES.map((c) => <option key={c}>{c}</option>)}
            </select>
          </label>
        </div>
      </fieldset>
      <ErrorNote message={error} />
      {created && (
        <p className="rounded-lg bg-green-50 text-green-800 text-[13px] px-3 py-2 break-all">
          {t("agent_tokens.shown_once")} <code>{created}</code>
        </p>
      )}
      <button type="submit" className={BTN_PRIMARY}>
        {t("agent_tokens.submit")}
      </button>
    </form>
  );
}
