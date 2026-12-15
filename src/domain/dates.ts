/** Calendar dates are YYYY-MM-DD strings; all arithmetic is in UTC so no time zone can shift a date. */
const MIN_YEAR = 1900;
const MAX_ISO = "9999-12-31";
const ISO = /^(\d{4})-(\d{2})-(\d{2})$/;
const DAY_MS = 86_400_000;

const toUtc = (iso: string) => {
  const [, y, m, d] = ISO.exec(iso)!;
  return Date.UTC(Number(y), Number(m) - 1, Number(d));
};
const fromUtc = (ms: number) => {
  const iso = new Date(ms).toISOString();
  return iso.startsWith("+") ? MAX_ISO : iso.slice(0, 10);
};

export function isValidIsoDate(value: string): boolean {
  return ISO.test(value) && Number(value.slice(0, 4)) >= MIN_YEAR && fromUtc(toUtc(value)) === value;
}

export function addDaysIso(iso: string, days: number): string {
  return fromUtc(toUtc(iso) + days * DAY_MS);
}

/** Clamps to the last day of a shorter month: 2026-01-31 + 1 month = 2026-02-28. */
export function addMonthsIso(iso: string, months: number): string {
  const [, y, m, d] = ISO.exec(iso)!;
  const total = Number(y) * 12 + (Number(m) - 1) + months;
  const year = Math.floor(total / 12);
  const month = total % 12;
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return fromUtc(Date.UTC(year, month, Math.min(Number(d), lastDay)));
}

export function daysBetween(fromIso: string, toIso: string): number {
  return Math.round((toUtc(toIso) - toUtc(fromIso)) / DAY_MS);
}

