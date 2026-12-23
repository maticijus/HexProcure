"use client";

import { currentLocaleName, locales, t } from "@/lib/i18n";

/** One button per registered locale, each under its own name. `compact` shortens the names in the narrow sidebar. */
export function LocaleSwitch({ compact = false }: { compact?: boolean }) {
  const current = currentLocaleName();

  async function choose(locale: string) {
    const res = await fetch("/api/v1/locale", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ locale }),
    });
    // A full reload: the whole page, layouts included, is rendered again in the new language.
    if (res.ok) window.location.reload();
  }

  return (
    <div role="group" aria-label={t("locale.label")} className="flex flex-wrap justify-center gap-1">
      {Object.entries(locales).map(([key, pack]) => (
        <button
          key={key}
          type="button"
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
    </div>
  );
}
