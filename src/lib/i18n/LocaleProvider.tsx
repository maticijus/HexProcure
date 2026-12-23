"use client";

import { usePathname, useSearchParams } from "next/navigation";
import { createContext, use, useEffect, useRef } from "react";
import { LOCALE_CHANGED, setBrowserLocale, setTreeLocaleReader } from "./index";

const LocaleContext = createContext<string | null>(null);

function useTreeLocale(): string | null {
  return use(LocaleContext);
}
setTreeLocaleReader(useTreeLocale);

/**
 * The locale cookie is shared by all tabs, the layouts of an open tab are not rendered again. When another tab
 * switches the language, this one loads anew after its next navigation, not at once: typed input survives the switch.
 */
function useReloadAfterSwitchElsewhere() {
  const address = `${usePathname()}?${useSearchParams()}`;
  const stale = useRef(false);
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key === LOCALE_CHANGED) stale.current = true;
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);
  useEffect(() => {
    if (stale.current) window.location.reload();
  }, [address]);
}

export function LocaleProvider({ locale, children }: { locale: string; children: React.ReactNode }) {
  setBrowserLocale(locale);
  useReloadAfterSwitchElsewhere();
  return <LocaleContext value={locale}>{children}</LocaleContext>;
}
