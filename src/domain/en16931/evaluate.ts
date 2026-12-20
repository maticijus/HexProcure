import { bindEn16931 } from "./bind";
import type { EInvoiceDocument, En16931Rule } from "./model";
import { ARTEFACT, type En16931Failed, type En16931Result } from "./result";
import { EN16931_RULES } from "./rules";

const MAX_LINES = 20;

/** Runs the given rules. A rule that throws is a defect of the rule, not a finding: the error goes up. */
export function evaluateRules(document: EInvoiceDocument, rules: En16931Rule[]): En16931Result {
  const { doc, unread } = bindEn16931(document);
  const syntax = document.format;
  const failed: En16931Failed[] = [];
  for (const rule of rules) {
    const hits = rule.check(doc, syntax);
    if (hits.length === 0) continue;
    const lines = [...new Set(hits.flatMap((hit) => (hit.line === undefined ? [] : [hit.line])))].sort((a, b) => a - b).slice(0, MAX_LINES);
    failed.push({
      id: rule.id,
      level: rule.level[syntax],
      sentence: rule.sentence,
      count: hits.length,
      ...(lines.length > 0 ? { lines } : {}),
    });
  }
  failed.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return {
    artefact: ARTEFACT,
    syntax,
    rulesRun: rules.length,
    failed,
    structure: { foreignNamespaceElements: document.foreign.count, unreadElements: unread.count, unreadSamples: unread.samples },
  };
}

export function validateEn16931(document: EInvoiceDocument): En16931Result {
  return evaluateRules(document, EN16931_RULES);
}
