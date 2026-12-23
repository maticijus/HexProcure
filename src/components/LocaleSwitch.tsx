"use client";

import { useState } from "react";
import { LOCALE_CHANGED, currentLocaleName, locales, t } from "@/lib/i18n";

function tellOtherTabs() {
  try {
    window.localStorage.setItem(LOCALE_CHANGED, String(Date.now()));
  } catch {
    // Storage is blocked: other tabs keep their language until they are loaded again.
  }
}

/** One button per registered locale, each under its own name. `compact` shortens the names in the narrow sidebar. */
export function LocaleSwitch({ compact = false }: { compact?: boolean }) {
  const current = currentLocaleName();
  const [error, setError] = useState<string | null>(null);

  async function choose(locale: string) {
    setError(null);
    const res = await fetch("/api/v1/locale", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ locale }),
    }).catch(() => null);
    if (!res?.ok) {
      setError(res?.status === 429 ? t("login.too_many_requests") : t("login.request_failed"));
      return;
    }
    tellOtherTabs();
    // A full reload: the whole page, layouts included, is rendered again in the new language.
    window.location.reload();
  }

  return (
    <div role="group" aria-label={t("locale.label")} className="flex flex-wrap justify-center gap-1">
      {Object.entries(locales).map(([key, pack]) => (
        <button
          key={key}
          type="button"
          lang={pack.lang}
          onClick={() => choose(key)}
          aria-pressed={key === current}
          title={pack.name}
          className="h-7 min-w-7 rounded-lg px-2 text-xs font-medium text-[var(--ink-muted)] hover:bg-[var(--bg-hover)] aria-pressed:bg-[var(--bg-hover)] aria-pressed:text-[var(--ink-primary)]"
        >
          <span className={compact ? "max-[960px]:sr-only" : undefined}>{pack.name}</span>
          {compact && (
            <span aria-hidden className="hidden uppercase max-[960px]:inline">{key.slice(0, 2)}</span>
          )}
        </button>
      ))}
      {error && <p role="alert" className="w-full text-center text-xs text-red-700">{error}</p>}
    </div>
  );
}
