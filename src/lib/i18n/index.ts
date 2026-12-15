import { en, type MessageKey } from "./en";
import { pirate } from "./locales/pirate";

export type { MessageKey };

export type Messages = Partial<Record<MessageKey, string>>;
export interface LocalePack {
  /** Value for <html lang>. */
  lang: string;
  messages: Messages;
}

/** Write every pack with this: it rejects keys that English does not have. */
export function definePack(lang: string, messages: Messages): LocalePack {
  return { lang, messages };
}

// Register a locale here: one import plus one entry.
export const locales: Record<string, LocalePack> = { en: definePack("en", en), pirate };

// The browser cannot read HEXPROCURE_LOCALE; LocaleProvider copies it here during render.
let browserLocale = "en";
export function setBrowserLocale(locale: string): void {
  browserLocale = locale;
}

function activePack(): LocalePack {
  const name = typeof window === "undefined" ? process.env.HEXPROCURE_LOCALE : browserLocale;
  return locales[name ?? "en"] ?? locales.en;
}

export function currentLocaleName(): string {
  const name = process.env.HEXPROCURE_LOCALE ?? "en";
  return name in locales ? name : "en";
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
