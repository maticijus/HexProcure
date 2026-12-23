import * as React from "react";
import { en, type MessageKey } from "./en";
import { de } from "./locales/de";
import { pirate } from "./locales/pirate";
import { cs } from "./locales/cs";

export type { MessageKey };

export type Messages = Partial<Record<MessageKey, string>>;
export interface LocalePack {
  /** Value for <html lang>. */
  lang: string;
  /** The language's own name, as the switch lists it. */
  name: string;
  messages: Messages;
}

/** Write every pack with this: it rejects keys that English does not have. */
export function definePack(lang: string, messages: Messages, name = lang): LocalePack {
  return { lang, name, messages };
}

// Register a locale here: one import plus one entry.
export const locales: Record<string, LocalePack> = { en: definePack("en", en, "English"), pirate, cs, de };

export const LOCALE_COOKIE = "hexprocure_locale";
/** localStorage key the switch writes to tell other tabs. The value is a time stamp, never a locale. */
export const LOCALE_CHANGED = "hexprocure_locale_changed";

// Own keys only: the value can come from a cookie, and "constructor" is not a locale.
export const isLocale = (name: unknown): name is string => typeof name === "string" && Object.hasOwn(locales, name);

/** The locale of a request: the cookie value if it is registered, else HEXPROCURE_LOCALE, else en. */
export function pickLocale(cookie?: string): string {
  if (isLocale(cookie)) return cookie;
  const instance = process.env.HEXPROCURE_LOCALE;
  return isLocale(instance) ? instance : "en";
}

// Server components: React.cache gives one cell per request.
const requestCell = React.cache((): { locale?: string } => ({}));
export function setRequestLocale(locale: string): void {
  requestCell().locale = locale;
}

// The server render of client components is a separate pass without that cell; LocaleProvider registers a
// reader of its context here. The function is the same for every request, the value it reads is not.
let readTreeLocale: (() => string | null) | undefined;
export function setTreeLocaleReader(reader: () => string | null): void {
  readTreeLocale = reader;
}

// The browser has one user; LocaleProvider copies the locale of the page here during render.
let browserLocale = "en";
export function setBrowserLocale(locale: string): void {
  if (typeof window !== "undefined") browserLocale = locale;
}

function treeLocale(): string | null {
  try {
    return readTreeLocale?.() ?? null;
  } catch {
    return null; // t() outside a render: there is no tree to read
  }
}

export function currentLocaleName(): string {
  if (typeof window !== "undefined") return browserLocale;
  return requestCell().locale ?? treeLocale() ?? pickLocale();
}

function activePack(): LocalePack {
  return locales[currentLocaleName()] ?? locales.en;
}

export function currentLang(): string {
  return activePack().lang;
}

type Slots<S extends string> = S extends `${string}{${infer K}}${infer R}` ? K | Slots<R> : never;
type Vars<K extends MessageKey> = Slots<(typeof en)[K]>;
/** Keys whose English message has no {placeholder}. */
export type PlainKey = { [K in MessageKey]: [Vars<K>] extends [never] ? K : never }[MessageKey];

function translate(key: MessageKey, vars?: Record<string, string | number>): string {
  const template = activePack().messages[key] ?? en[key] ?? key;
  if (!vars) return template;
  return template.replace(/\{(\w+)\}/g, (m, name: string) => (name in vars ? String(vars[name]) : m));
}

/** Placeholders are checked against the English message: a missing or misspelled one is a type error. */
export function t<K extends MessageKey>(
  key: K,
  ...args: [Vars<K>] extends [never] ? [] : [vars: Record<Vars<K>, string | number>]
): string {
  return translate(key, args[0]);
}

type EnumGroup = "status" | "role" | "kind" | "cadence" | "entity" | "qboStatus" | "decision" | "contractStatus" | "contractType" | "matchException" | "auditAction" | "auditEntity" | "auditKey";

export function hasEnumLabel(group: EnumGroup, value: string): boolean {
  return `${group}.${value}` in en;
}

/** Label for a database enum value; unknown values are shown as they are. */
export function enumLabel(group: EnumGroup, value: string): string {
  return hasEnumLabel(group, value) ? translate(`${group}.${value}` as MessageKey) : value;
}
