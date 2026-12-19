import { invoiceTaxSummary } from "../invoice-tax";
import type { CheckKind, CheckResult, FactField, InvoiceFacts, InvoiceLineFacts, RuleParams } from "./model";

type Check = (fields: FactField[], params: RuleParams, facts: InvoiceFacts) => CheckResult;

const pass = (ok: boolean): CheckResult => ({ outcome: ok ? "PASS" : "FAIL" });
const NA: CheckResult = { outcome: "NOT_APPLICABLE" };
const NC: CheckResult = { outcome: "NOT_CONFIGURED" };

function isSet(v: unknown): boolean {
  if (v === null || v === undefined) return false;
  return typeof v === "string" ? v.trim() !== "" : true;
}

const prop = (field: FactField) => field.slice(field.indexOf(".") + 1);
const invoiceValue = (facts: InvoiceFacts, field: FactField): unknown =>
  field.startsWith("invoice.") ? (facts as unknown as Record<string, unknown>)[prop(field)] : undefined;
const lineValue = (line: InvoiceLineFacts, field: FactField): unknown =>
  field.startsWith("line.") ? (line as unknown as Record<string, unknown>)[prop(field)] : undefined;

const present: Check = (fields, _p, facts) => pass(fields.every((f) => isSet(invoiceValue(facts, f))));

const eachLinePresent: Check = (fields, _p, facts) => {
  if (facts.lines.length === 0) return { outcome: "FAIL", lines: [] };
  const lines = facts.lines.flatMap((l, i) => (fields.every((f) => isSet(lineValue(l, f))) ? [] : [i + 1]));
  return lines.length === 0 ? { outcome: "PASS" } : { outcome: "FAIL", lines };
};

const taxRateAllowed: Check = (_f, params, facts) => {
  const allowed = params.allowedRatesBps;
  if (!allowed || allowed.length === 0) return NC;
  const lines = facts.lines.flatMap((l, i) => (l.taxRateBps === null || allowed.includes(l.taxRateBps) ? [] : [i + 1]));
  return lines.length === 0 ? { outcome: "PASS" } : { outcome: "FAIL", lines };
};

const IGNORED = /[ .-]/g;
const isDigits = (s: string) => s !== "" && [...s].every((c) => c >= "0" && c <= "9");
const isLetters = (s: string) => s !== "" && [...s].every((c) => c >= "A" && c <= "Z");

/** Literal comparison only: a prefix is text, never a pattern. */
const format: Check = (fields, params, facts) => {
  const fmt = params.idFormat;
  const prefixes = fmt?.prefixes?.length ? fmt.prefixes : undefined;
  if (!fmt || (!prefixes && fmt.prefixLetters === undefined && fmt.digits === undefined)) return NC;
  const raw = invoiceValue(facts, fields[0]);
  if (!isSet(raw)) return NA;
  const value = String(raw).toUpperCase().replace(IGNORED, "");
  const restOk = (rest: string) => (fmt.digits === undefined ? true : rest.length === fmt.digits && isDigits(rest));
  const byPrefix = (prefixes ?? (fmt.prefixLetters === undefined ? [""] : [])).some(
    (p) => value.startsWith(p) && restOk(value.slice(p.length)),
  );
  const n = fmt.prefixLetters;
  const byLetters = n !== undefined && value.length >= n && isLetters(value.slice(0, n)) && restOk(value.slice(n));
  return pass(byPrefix || byLetters);
};

const currencyIs: Check = (_f, params, facts) =>
  params.currency ? pass(facts.currency.toUpperCase() === params.currency.toUpperCase()) : NC;

const taxMatchesLines: Check = (_f, params, facts) => {
  if (facts.statedTaxMinor === null) return NA;
  const s = invoiceTaxSummary(facts.lines, facts.currency, facts.statedTaxMinor);
  if (s.differenceMinor === null) return NA;
  return pass(Math.abs(s.differenceMinor) <= (params.toleranceMinor ?? 0));
};

/** NaN unless the text is an existing calendar day written YYYY-MM-DD. */
function dayNumber(iso: string): number {
  const [y, m, d] = iso.split("-").map(Number);
  const ms = Date.UTC(y, m - 1, d);
  const plain = iso.length === 10 && new Date(ms).toISOString().slice(0, 10) === iso;
  return plain ? ms / 86_400_000 : NaN;
}

const issueDateWindow: Check = (_f, params, facts) => {
  const { maxAgeDays, maxFutureDays } = params;
  if (maxAgeDays === undefined && maxFutureDays === undefined) return NC;
  const today = dayNumber(facts.today);
  if (Number.isNaN(today)) throw new Error(`today must be a YYYY-MM-DD date, got "${facts.today}"`);
  const issued = facts.issueDate ? dayNumber(facts.issueDate) : NaN;
  if (Number.isNaN(issued)) return NA;
  const age = today - issued;
  const tooOld = maxAgeDays !== undefined && age > maxAgeDays;
  const tooNew = maxFutureDays !== undefined && -age > maxFutureDays;
  return pass(!tooOld && !tooNew);
};

export const CHECKS: Record<CheckKind, Check> = {
  present,
  each_line_present: eachLinePresent,
  tax_rate_allowed: taxRateAllowed,
  format,
  currency_is: currencyIs,
  tax_matches_lines: taxMatchesLines,
  issue_date_window: issueDateWindow,
};
