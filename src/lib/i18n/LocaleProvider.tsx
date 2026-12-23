"use client";

import { createContext, use } from "react";
import { setBrowserLocale, setTreeLocaleReader } from "./index";

const LocaleContext = createContext<string | null>(null);

function useTreeLocale(): string | null {
  return use(LocaleContext);
}
setTreeLocaleReader(useTreeLocale);

export function LocaleProvider({ locale, children }: { locale: string; children: React.ReactNode }) {
  setBrowserLocale(locale);
  return <LocaleContext value={locale}>{children}</LocaleContext>;
}
