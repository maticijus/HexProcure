import { AGING_BUCKETS, type CurrencyAging } from "@/domain/payables";
import { currencyDigits } from "@/domain/money";

export const AGING_CSV_HEADER = "currency,supplier,not_due,days_1_30,days_31_60,days_61_90,days_over_90,no_due_date,total,tax_unknown";

/** Minor units to decimal text by string padding, never through a float. */
export function minorToDecimal(minor: number, currency: string): string {
  const digits = currencyDigits(currency);
  const sign = minor < 0 ? "-" : "";
  const text = String(Math.abs(minor)).padStart(digits + 1, "0");
  const whole = text.slice(0, text.length - digits);
  return digits === 0 ? sign + whole : `${sign}${whole}.${text.slice(text.length - digits)}`;
}

function textCell(value: string): string {
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

export function agingToCsv(currencies: CurrencyAging[]): string {
  const lines = [AGING_CSV_HEADER];
  for (const { currency, suppliers, total } of currencies) {
    // The currency total line has an empty supplier cell, so a supplier named TOTAL stays distinct.
    const row = (name: string, s: typeof total) =>
      [
        currency,
        textCell(name),
        ...AGING_BUCKETS.map((b) => minorToDecimal(s[b], currency)),
        minorToDecimal(s.totalMinor, currency),
        String(s.taxUnknown),
      ].join(",");
    for (const s of suppliers) lines.push(row(s.supplierName, s));
    lines.push(row("", total));
  }
  return lines.join("\n") + "\n";
}
