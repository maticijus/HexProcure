"use client";

import { setBrowserLocale } from "./index";

export function LocaleProvider({ locale, children }: { locale: string; children: React.ReactNode }) {
  setBrowserLocale(locale);
  return children;
}
