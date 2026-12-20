import { invoiceTaxSummary } from "../invoice-tax";
import { CHECKS } from "./checks";
import { FACT_FIELDS, type CheckOutcome, type InvoiceFacts, type Rule, type RuleLevel } from "./model";

export interface RuleResult {
  key: string;
  level: RuleLevel;
  label: string;
  outcome: CheckOutcome | "NOT_CHECKED";
  lines?: number[];
}

export interface Evaluation {
  results: RuleResult[];
  failed: RuleResult[];
  blocked: boolean;
}

/** An invoice in another currency is not converted: the threshold applies only in its own currency. */
function belowThreshold(rule: Rule, facts: InvoiceFacts): boolean {
  const { thresholdMinor, thresholdCurrency } = rule.params;
  if (thresholdMinor === undefined || !thresholdCurrency) return false;
  if (facts.currency.toUpperCase() !== thresholdCurrency.toUpperCase()) return false;
  const s = invoiceTaxSummary(facts.lines, facts.currency, facts.statedTaxMinor);
  return (s.grossMinor ?? s.netMinor) < thresholdMinor;
}

function evaluateOne(rule: Rule, facts: InvoiceFacts): RuleResult {
  const base = { key: rule.key, level: rule.level, label: rule.label };
  if (rule.check.fields.some((f) => !FACT_FIELDS[f].held)) return { ...base, outcome: "NOT_CHECKED" };
  if (belowThreshold(rule, facts)) return { ...base, outcome: "NOT_APPLICABLE" };
  const r = CHECKS[rule.check.kind](rule.check.fields, rule.params, facts);
  return r.lines ? { ...base, outcome: r.outcome, lines: r.lines } : { ...base, outcome: r.outcome };
}

export function evaluateRules(rules: Rule[], facts: InvoiceFacts): Evaluation {
  const results = rules.filter((r) => r.level !== "OFF").map((r) => evaluateOne(r, facts));
  const failed = results.filter((r) => r.outcome === "FAIL");
  return { results, failed, blocked: failed.some((r) => r.level === "BLOCK") };
}
