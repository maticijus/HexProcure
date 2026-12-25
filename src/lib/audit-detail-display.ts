import { formatMoney } from "@/lib/format";
import { enumLabel, t, type PlainKey } from "@/lib/i18n";
import { en } from "@/lib/i18n/en";

const label = (key: string) => enumLabel("auditKey", key.replace(/Minor$/, "").replace(/Id$/, ""));
const CURRENCY = /\bcurrency: ([A-Z]{3})\b/;

function catalogText(group: "reason" | "code", value: string): string {
  const key = `agent_activity.${group}.${value}`;
  return Object.hasOwn(en, key) ? t(key as PlainKey) : value;
}

/** Why a submit of an agent token went to a person. */
export const reasonLabel = (reason: string) => catalogText("reason", reason);
/** Why the app refused a call of an agent token. */
export const refusalLabel = (code: string) => catalogText("code", code);

/** Page-side wording for the audit API's raw detail: Minor amounts as money when a currency is known (else a plain number),
 *  common keys named from the catalog, the raw key kept as fallback. Nested "key: value" text is handled the same way. */
export function displayDetail(detail: Record<string, string>, entityCurrency?: string | null): [string, string][] {
  const top = detail.currency ?? Object.values(detail).map((v) => CURRENCY.exec(v)?.[1]).find(Boolean) ?? entityCurrency ?? undefined;
  return Object.entries(detail).flatMap(([key, raw]): [string, string][] => {
    // only this payload holds a closed reason code; a `reason` elsewhere is a person's own text
    const value = key === "autoApproval" ? raw.replace(/\breason: (\w+)/, (_m, code: string) => `reason: ${reasonLabel(code)}`) : raw;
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
