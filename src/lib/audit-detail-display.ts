import { formatMoney } from "@/lib/format";
import { enumLabel } from "@/lib/i18n";

const label = (key: string) => enumLabel("auditKey", key.replace(/Minor$/, "").replace(/Id$/, ""));
const CURRENCY = /\bcurrency: ([A-Z]{3})\b/;

/** Page-side wording for the audit API's raw detail: Minor amounts as money when a currency is known (else a plain number),
 *  common keys named from the catalog, the raw key kept as fallback. Nested "key: value" text is handled the same way. */
export function displayDetail(detail: Record<string, string>, entityCurrency?: string | null): [string, string][] {
  const top = detail.currency ?? Object.values(detail).map((v) => CURRENCY.exec(v)?.[1]).find(Boolean) ?? entityCurrency ?? undefined;
  return Object.entries(detail).flatMap(([key, value]): [string, string][] => {
    const cur = CURRENCY.exec(value)?.[1] ?? top;
    if (/Minor$/.test(key) && /^-?\d+$/.test(value)) return [[label(key), cur ? formatMoney(Number(value), cur) : value]];
    const hasMoney = /\w+Minor: -?\d+/.test(value);
    const text = value
      .replace(/(\w+): ?(-?\d+)?/g, (m, k: string, n?: string) => {
        if (n !== undefined && k.endsWith("Minor")) return `${label(k)}: ${cur ? formatMoney(Number(n), cur) : n}`;
        return m.replace(k, label(k));
      })
      .replace(hasMoney ? /(^|, )currency: [A-Z]{3}(, |$)/ : /$^/, (_m, a: string, b: string) => (a && b ? ", " : ""));
    return [[label(key), text]];
  });
}
