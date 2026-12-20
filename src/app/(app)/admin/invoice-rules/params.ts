import { parseMajorAmount } from "@/domain/money";
import { formatBps, parsePercentToBps } from "@/domain/invoice-tax";
import { toMajorUnitsInput } from "@/lib/format";
import type { CheckKind, RuleParams } from "@/domain/invoice-rules/model";
import type { MessageKey } from "@/lib/i18n";

export type ParamName = "thresholdMinor" | "thresholdCurrency" | "allowedRatesBps" | "currency" | "toleranceMinor" | "maxAgeDays" | "maxFutureDays" | "prefixes" | "prefixLetters" | "digits";
export type Form = Record<ParamName, string>;
export type ErrKey = Extract<MessageKey, `invoice_rules.err.${string}`>;

/** Shown for an empty prefix entry (no prefix) so that it survives the round trip. */
const NO_PREFIX = '""';

const BY_KIND: Record<CheckKind, ParamName[]> = {
  present: [],
  each_line_present: [],
  tax_rate_allowed: ["allowedRatesBps"],
  format: ["prefixes", "prefixLetters", "digits"],
  currency_is: ["currency"],
  tax_matches_lines: ["toleranceMinor"],
  issue_date_window: ["maxAgeDays", "maxFutureDays"],
};

/** The parameters a rule of this kind reads. Every kind may also hold a threshold. */
export const paramNames = (kind: CheckKind): ParamName[] => [...BY_KIND[kind], "thresholdMinor", "thresholdCurrency"];

export function toForm(p: RuleParams): Form {
  const s = (v: number | string | undefined) => (v === undefined ? "" : String(v));
  return {
    thresholdMinor: p.thresholdMinor !== undefined && p.thresholdCurrency ? toMajorUnitsInput(p.thresholdMinor, p.thresholdCurrency) : "",
    thresholdCurrency: s(p.thresholdCurrency),
    allowedRatesBps: (p.allowedRatesBps ?? []).map((b) => formatBps(b).replace("%", "")).join(", "),
    currency: s(p.currency),
    toleranceMinor: s(p.toleranceMinor),
    maxAgeDays: s(p.maxAgeDays),
    maxFutureDays: s(p.maxFutureDays),
    prefixes: p.idFormat?.prefixes?.map((x) => (x === "" ? NO_PREFIX : x)).join(",") ?? "",
    prefixLetters: s(p.idFormat?.prefixLetters),
    digits: s(p.idFormat?.digits),
  };
}

type Out = { ok: true; params: RuleParams } | { ok: false; error: ErrKey };
const WHOLE = /^\d{1,10}$/;

/** Form text to parameters. Only the fields the kind reads are used; the server validates again. */
export function fromForm(kind: CheckKind, f: Form): Out {
  const names = paramNames(kind);
  const p: RuleParams = {};
  const whole = (n: ParamName) => (f[n].trim() === "" ? undefined : WHOLE.test(f[n].trim()) ? Number(f[n].trim()) : null);
  for (const n of ["toleranceMinor", "maxAgeDays", "maxFutureDays"] as const) {
    if (!names.includes(n)) continue;
    const v = whole(n);
    if (v === null) return { ok: false, error: "invoice_rules.err.number" };
    if (v !== undefined) p[n] = v;
  }
  if (names.includes("currency") && f.currency.trim()) p.currency = f.currency.trim().toUpperCase();
  if (names.includes("allowedRatesBps")) {
    const parts = f.allowedRatesBps.split(",").map((x) => x.trim()).filter(Boolean);
    const rates = parts.map(parsePercentToBps);
    if (rates.some((r) => !r.ok)) return { ok: false, error: "invoice_rules.err.rates" };
    p.allowedRatesBps = rates.map((r) => (r.ok ? r.bps : 0));
  }
  if (names.includes("prefixes")) {
    const id: NonNullable<RuleParams["idFormat"]> = {};
    if (f.prefixes !== "") id.prefixes = f.prefixes.split(",").map((x) => (x.trim() === NO_PREFIX ? "" : x.trim().toUpperCase()));
    for (const n of ["prefixLetters", "digits"] as const) {
      const v = whole(n);
      if (v === null) return { ok: false, error: "invoice_rules.err.number" };
      if (v !== undefined) id[n] = v;
    }
    p.idFormat = id;
  }
  const amount = f.thresholdMinor.trim();
  const cur = f.thresholdCurrency.trim().toUpperCase();
  if (amount || cur) {
    const parsed = cur.length === 3 ? parseMajorAmount(amount, cur, { allowZero: true }) : null;
    if (!parsed?.ok) return { ok: false, error: "invoice_rules.err.amount" };
    p.thresholdMinor = parsed.minor;
    p.thresholdCurrency = cur;
  }
  return { ok: true, params: p };
}

/** Plain text for a read-only view and for the template value. */
export const paramsText = (p: RuleParams | undefined) => (p && Object.keys(p).length ? JSON.stringify(p) : "");
