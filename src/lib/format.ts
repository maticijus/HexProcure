import { currentLang } from "./i18n";

const ISO_4217 = /^[A-Z]{3}$/;

export const SUPPORTED_CURRENCIES = ["EUR", "USD", "GBP", "CZK", "PLN", "CHF"] as const;

export function isIsoCurrency(code: string): boolean {
  return ISO_4217.test(code);
}

/** The language tag of the active pack; English (pirate too) keeps the tag it was always shown in. */
function displayTag(english: "en-US" | "en-GB"): string {
  const lang = currentLang();
  return lang === "en" || lang.startsWith("en-") ? english : lang;
}

export function formatMoney(minor: number, currency: string, locale = displayTag("en-US")): string {
  if (!Number.isInteger(minor)) throw new RangeError("minor units must be an integer");
  if (!isIsoCurrency(currency)) throw new RangeError(`invalid ISO 4217 currency: ${currency}`);
  const formatter = new Intl.NumberFormat(locale, { style: "currency", currency });
  const digits = formatter.resolvedOptions().maximumFractionDigits ?? 2;
  return formatter.format(minor / 10 ** digits);
}

export function toMinorUnits(major: number, currency: string): number {
  const digits = new Intl.NumberFormat("en-US", { style: "currency", currency }).resolvedOptions()
    .maximumFractionDigits;
  return Math.round(major * 10 ** (digits ?? 2));
}

/** Minor units as a plain decimal string for a form input, e.g. 12345 EUR to "123.45". */
export function toMajorUnitsInput(minor: number, currency: string): string {
  const digits = new Intl.NumberFormat("en-US", { style: "currency", currency }).resolvedOptions()
    .maximumFractionDigits ?? 2;
  return (minor / 10 ** digits).toFixed(digits);
}

export function currencySymbol(currency: string, locale = displayTag("en-US")): string {
  if (!isIsoCurrency(currency)) throw new RangeError(`invalid ISO 4217 currency: ${currency}`);
  const parts = new Intl.NumberFormat(locale, { style: "currency", currency }).formatToParts(0);
  return parts.find((p) => p.type === "currency")?.value ?? currency;
}

/** Any date a screen shows: a calendar date, a timestamp string or a Date, read in UTC. */
export function formatDateValue(value: string | Date): string {
  const iso = typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : new Date(value).toISOString().slice(0, 10);
  return formatDate(iso);
}

/** A calendar date (YYYY-MM-DD) as "31 Dec 2026" without any time zone shift. */
export function formatDate(iso: string): string {
  return new Date(`${iso}T00:00:00Z`).toLocaleDateString(displayTag("en-GB"), {
    timeZone: "UTC",
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}
