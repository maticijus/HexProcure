// Links the rule set check (stored fields, live) to the EN 16931 file check (read once, stored).
// Pure: no I/O. A rule set result and the findings linked to its fields become one row.
import type { FactField } from "../invoice-rules/model";

/** The EN 16931 rule ids of each field a rule set check reads. A field not listed here has no link. */
export const RULE_SET_LINKS: Partial<Record<FactField, string[]>> = {
  "invoice.number": ["BR-02"],
  "invoice.issueDate": ["BR-03"],
  "invoice.currency": ["BR-05"],
  "line.description": ["BR-25"],
  "line.quantity": ["BR-22"],
  "line.unitPriceMinor": ["BR-26"],
  "line.taxRateBps": ["BR-S-05", "BR-Z-05", "BR-E-05", "BR-AE-05", "BR-IC-05", "BR-G-05", "BR-O-05", "BR-IG-05", "BR-IP-05"],
  "invoice.statedTaxMinor": ["BR-CO-14"],
  "supplier.taxId": ["BR-CO-09", "BR-CO-26"],
};

export interface StoredFinding {
  id: string;
  level: "fatal" | "warning";
  sentence?: string;
  count: number;
  lines?: number[];
}

export interface RuleSetRow {
  key: string;
  level: "WARN" | "BLOCK";
  label: string;
  lines?: number[];
  /** The fields the rule reads. */
  fields: FactField[];
}

export interface CheckRow {
  sources: ("RULE_SET" | "FILE_CHECK")[];
  key?: string;
  ruleIds: string[];
  level: "WARN" | "BLOCK" | "fatal" | "warning";
  label: string;
  lines?: number[];
}

/** Rule set rows first, in their order; then the findings no rule set row took, in their order. */
export function mergeCheckRows(results: RuleSetRow[], findings: StoredFinding[]): CheckRow[] {
  const taken = new Set<string>();
  const rows: CheckRow[] = results.map((r) => {
    const linked = new Set(r.fields.flatMap((f) => RULE_SET_LINKS[f] ?? []));
    const ruleIds = findings.filter((f) => linked.has(f.id) && !taken.has(f.id)).map((f) => f.id);
    ruleIds.forEach((id) => taken.add(id));
    return {
      sources: ruleIds.length > 0 ? ["RULE_SET", "FILE_CHECK"] : ["RULE_SET"],
      key: r.key,
      ruleIds,
      level: r.level,
      label: r.label,
      ...(r.lines ? { lines: r.lines } : {}),
    };
  });
  for (const f of findings) {
    if (taken.has(f.id)) continue;
    rows.push({ sources: ["FILE_CHECK"], ruleIds: [f.id], level: f.level, label: f.sentence ?? f.id, ...(f.lines ? { lines: f.lines } : {}) });
  }
  return rows;
}
