import { FACT_FIELDS, type CheckKind, type IdFormat, type Rule, type RuleLevel, type RuleParams, type RuleTemplate } from "./model";

const ORDER: RuleLevel[] = ["OFF", "WARN", "BLOCK"];

export function maxLevel(rule: Rule): RuleLevel {
  const fields = rule.check.fields;
  if (fields.length === 0) throw new Error(`Rule ${rule.key} names no field`);
  if (fields.some((f) => !FACT_FIELDS[f].held)) return "OFF";
  if (fields.some((f) => !FACT_FIELDS[f].fixable)) return "WARN";
  return "BLOCK";
}

const lower = (a: RuleLevel, b: RuleLevel): RuleLevel => (ORDER.indexOf(a) <= ORDER.indexOf(b) ? a : b);

/** The copy an install stores: each level lowered to what its fields allow. Nothing is shared with the template. */
export function applyTemplate(template: RuleTemplate): Rule[] {
  return structuredClone(template.rules).map((r) => ({ ...r, level: lower(r.level, maxLevel(r)) }));
}

export interface EditError {
  field: string;
  message: string;
}
export type EditResult = { ok: true; rule: Rule } | { ok: false; errors: EditError[] };

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isInt = (v: unknown, min: number, max: number): v is number => Number.isInteger(v) && (v as number) >= min && (v as number) <= max;
const isCurrency = (v: unknown): v is string => typeof v === "string" && v.length === 3 && [...v].every((c) => c >= "A" && c <= "Z");
const hasControl = (s: string) => [...s].some((c) => c.charCodeAt(0) < 32 || (c.charCodeAt(0) >= 127 && c.charCodeAt(0) <= 159));

const KIND_PARAMS: Record<CheckKind, string[]> = {
  present: [],
  each_line_present: [],
  tax_rate_allowed: ["allowedRatesBps"],
  format: ["idFormat"],
  currency_is: ["currency"],
  tax_matches_lines: ["toleranceMinor"],
  issue_date_window: ["maxAgeDays", "maxFutureDays"],
};

function parseIdFormat(v: unknown, errors: EditError[]): IdFormat | undefined {
  const bad = (f: string, m: string) => errors.push({ field: `params.idFormat.${f}`, message: m });
  if (!isObject(v)) return bad("idFormat", "must be an object"), undefined;
  const out: IdFormat = {};
  for (const [k, x] of Object.entries(v)) {
    if (k === "prefixes") {
      const ok = Array.isArray(x) && x.length <= 40 && x.every((p) => typeof p === "string" && p.length <= 4 && [...p].every((c) => c >= "A" && c <= "Z"));
      if (ok) out.prefixes = x as string[];
      else bad(k, "at most 40 entries of 0 to 4 capital letters");
    } else if (k === "prefixLetters") {
      if (isInt(x, 1, 4)) out.prefixLetters = x;
      else bad(k, "an integer from 1 to 4");
    } else if (k === "digits") {
      if (isInt(x, 1, 20)) out.digits = x;
      else bad(k, "an integer from 1 to 20");
    } else bad(k, "unknown member");
  }
  return out;
}

function parseRates(v: unknown): number[] | undefined {
  const ok = Array.isArray(v) && v.length <= 20 && new Set(v).size === v.length && v.every((r) => isInt(r, 0, 10000));
  return ok ? (v as number[]) : undefined;
}

function parseParams(input: unknown, rule: Rule, errors: EditError[]): RuleParams {
  const out: RuleParams = {};
  if (!isObject(input)) return errors.push({ field: "params", message: "must be an object" }), out;
  const allowed = [...KIND_PARAMS[rule.check.kind], "thresholdMinor", "thresholdCurrency"];
  const bad = (k: string, m: string) => errors.push({ field: `params.${k}`, message: m });
  const set = <K extends keyof RuleParams>(k: K, v: RuleParams[K] | undefined, m: string) => (v === undefined ? bad(k, m) : void (out[k] = v));
  for (const [k, v] of Object.entries(input)) {
    if (!allowed.includes(k)) bad(k, `not a parameter of a ${rule.check.kind} rule`);
    else if (k === "thresholdMinor") set(k, isInt(v, 0, 1_000_000_000_000) ? v : undefined, "an integer from 0 to 1000000000000");
    else if (k === "thresholdCurrency" || k === "currency") set(k, isCurrency(v) ? v : undefined, "three capital letters");
    else if (k === "allowedRatesBps") set(k, parseRates(v), "at most 20 unique integers from 0 to 10000");
    else if (k === "toleranceMinor") set(k, isInt(v, 0, 1_000_000) ? v : undefined, "an integer from 0 to 1000000");
    else if (k === "maxAgeDays" || k === "maxFutureDays") set(k, isInt(v, 0, 3650) ? v : undefined, "an integer from 0 to 3650");
    else if (k === "idFormat") set(k, parseIdFormat(v, errors), "invalid idFormat");
  }
  if ((out.thresholdMinor === undefined) !== (out.thresholdCurrency === undefined) && !errors.length) {
    bad(out.thresholdMinor === undefined ? "thresholdMinor" : "thresholdCurrency", "thresholdMinor and thresholdCurrency go together");
  }
  return out;
}

function parseLevel(v: unknown, rule: Rule, errors: EditError[]): RuleLevel {
  const max = maxLevel(rule);
  if (typeof v !== "string" || !ORDER.includes(v as RuleLevel)) {
    errors.push({ field: "level", message: "must be OFF, WARN or BLOCK" });
  } else if (ORDER.indexOf(v as RuleLevel) > ORDER.indexOf(max)) {
    const why = max === "OFF" ? "the app does not hold" : "no route can correct after the invoice is saved";
    const names = rule.check.fields.filter((f) => !FACT_FIELDS[f].held || (max === "WARN" && !FACT_FIELDS[f].fixable));
    errors.push({ field: "level", message: `${v} is refused, the highest level is ${max}: ${names.join(", ")} is a field ${why}` });
  } else return v as RuleLevel;
  return rule.level;
}

/** Accepts level, params and label only. Returns the new rule or the errors; throws nothing. */
export function parseRuleEdit(input: unknown, current: Rule): EditResult {
  const errors: EditError[] = [];
  if (current.check.fields.length === 0) return { ok: false, errors: [{ field: "check", message: "the rule names no field" }] };
  if (!isObject(input)) return { ok: false, errors: [{ field: "", message: "the edit must be an object" }] };
  const rule: Rule = { ...current };
  for (const [k, v] of Object.entries(input)) {
    if (k === "level") rule.level = parseLevel(v, current, errors);
    else if (k === "params") rule.params = parseParams(v, current, errors);
    else if (k === "label") {
      const t = typeof v === "string" ? v.trim() : "";
      if (t.length < 1 || t.length > 200 || hasControl(t)) errors.push({ field: "label", message: "1 to 200 characters, no control character" });
      else rule.label = t;
    } else errors.push({ field: k, message: "unknown member; only level, params and label can change" });
  }
  return errors.length ? { ok: false, errors } : { ok: true, rule };
}

const canon = (v: unknown): string =>
  JSON.stringify(v, (_k, x) => (isObject(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1))) : x));

export interface TemplateDiff {
  changed: { key: string; members: Partial<Pick<Rule, "level" | "params" | "label">> }[];
  /** Keys the template has and the set lacks. */
  missing: string[];
  /** Keys the set has and the template lacks. */
  extra: string[];
}

export function diffFromTemplate(rules: Rule[], template: RuleTemplate): TemplateDiff {
  const base = new Map(applyTemplate(template).map((r) => [r.key, r]));
  const have = new Set(rules.map((r) => r.key));
  const changed: TemplateDiff["changed"] = [];
  for (const r of rules) {
    const t = base.get(r.key);
    if (!t) continue;
    const members: TemplateDiff["changed"][number]["members"] = {};
    if (r.level !== t.level) members.level = t.level;
    if (canon(r.params) !== canon(t.params)) members.params = t.params;
    if (r.label !== t.label) members.label = t.label;
    if (Object.keys(members).length) changed.push({ key: r.key, members });
  }
  return {
    changed,
    missing: [...base.keys()].filter((k) => !have.has(k)),
    extra: rules.map((r) => r.key).filter((k) => !base.has(k)),
  };
}

/** The template rule replaces the one with that key, or is appended when the set lacks it. A key the template lacks changes nothing. */
export function resetRule(rules: Rule[], template: RuleTemplate, key: string): Rule[] {
  const fresh = applyTemplate(template).find((r) => r.key === key);
  if (!fresh) return structuredClone(rules);
  return rules.some((r) => r.key === key) ? rules.map((r) => (r.key === key ? fresh : structuredClone(r))) : [...structuredClone(rules), fresh];
}

export const resetAll = (template: RuleTemplate): Rule[] => applyTemplate(template);
