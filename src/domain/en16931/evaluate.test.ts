import { describe, expect, it } from "vitest";
import { evaluateRules, validateEn16931 } from "./evaluate";
import type { EInvoiceDocument, En16931Rule, XmlNode } from "./model";
import { EN16931_RULES } from "./rules";
import { CALC_RULES } from "./rules/calc";
import { CODE_RULES } from "./rules/codes";
import { CORE_RULES } from "./rules/core";
import { VAT_RULES } from "./rules/vat";

const el = (name: string, text = "", children: XmlNode[] = []): XmlNode => ({ name, attrs: {}, text, children });
const doc = (children: XmlNode[], foreign = { count: 0, samples: [] as string[] }): EInvoiceDocument => ({
  format: "UBL",
  root: "Invoice",
  tree: {},
  node: el("ubl:Invoice", "", children),
  foreign,
});
const rule = (id: string, hits: (number | undefined)[], extra: Partial<En16931Rule> = {}): En16931Rule => ({
  id,
  level: { UBL: "fatal", CII: "warning" },
  sentence: `test sentence ${id}`,
  fields: ["BT-1"],
  check: () => hits.map((line) => ({ line })),
  ...extra,
});

describe("registry", () => {
  it("is the four families in order, whatever they hold", () => {
    expect(EN16931_RULES).toEqual([...CORE_RULES, ...CALC_RULES, ...VAT_RULES, ...CODE_RULES]);
  });
});

describe("evaluateRules", () => {
  const lines = (n: number) => Array.from({ length: n }, (_, i) => el("cac:InvoiceLine", "", [el("cbc:ID", String(i + 1))]));

  it("gives an empty result for no rule", () => {
    expect(evaluateRules(doc([el("cbc:ID", "1")]), [])).toEqual({
      artefact: "1.3.17",
      syntax: "UBL",
      rulesRun: 0,
      failed: [],
      structure: { foreignNamespaceElements: 0, unreadElements: 0, unreadSamples: [] },
    });
  });

  it("validateEn16931 runs the registry", () => {
    expect(validateEn16931(doc([])).rulesRun).toBe(EN16931_RULES.length);
  });

  it("runs every rule, lists the failed ones sorted by id with the level of the syntax", () => {
    const rules = [
      rule("BR-20", [undefined]),
      rule("BR-02", []),
      rule("BR-10", [undefined, undefined, undefined]),
      rule("BR-01", [2, 1, 2]),
    ];
    const result = evaluateRules(doc(lines(2)), rules);
    expect(result.rulesRun).toBe(4);
    expect(result.failed.map((f) => f.id)).toEqual(["BR-01", "BR-10", "BR-20"]);
    expect(result.failed[0]).toEqual({ id: "BR-01", level: "fatal", sentence: "test sentence BR-01", count: 3, lines: [1, 2] });
    expect(result.failed[1].lines).toBeUndefined();
    expect(result.failed[1].count).toBe(3);
  });

  it("uses the level of the syntax", () => {
    const result = evaluateRules({ ...doc([]), format: "CII", root: "CrossIndustryInvoice" }, [rule("BR-01", [1])]);
    expect(result.syntax).toBe("CII");
    expect(result.failed[0].level).toBe("warning");
  });

  it("hands the rule the bound document and the syntax", () => {
    const seen: unknown[] = [];
    const spy = rule("BR-01", [], {
      check: (group, syntax) => {
        seen.push(group.bt["BT-1"]?.[0].text, syntax);
        return [];
      },
    });
    evaluateRules(doc([el("cbc:ID", "A-1")]), [spy]);
    expect(seen).toEqual(["A-1", "UBL"]);
  });

  it("keeps at most 20 line positions, sorted and without duplicates", () => {
    const hits = Array.from({ length: 60 }, (_, i) => 60 - i);
    const result = evaluateRules(doc([]), [rule("BR-01", [...hits, 3, 3])]);
    expect(result.failed[0].count).toBe(62);
    expect(result.failed[0].lines).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
  });

  it("carries the structure counts", () => {
    const result = evaluateRules(doc([el("cbc:Odd", "x")], { count: 3, samples: ["a:B"] }), []);
    expect(result.structure).toEqual({ foreignNamespaceElements: 3, unreadElements: 1, unreadSamples: ["ubl:Invoice/cbc:Odd"] });
  });

  it("does not catch a rule that throws", () => {
    const boom = rule("BR-01", [], {
      check: () => {
        throw new Error("rule bug");
      },
    });
    expect(() => evaluateRules(doc([]), [boom])).toThrow("rule bug");
  });

  it("never puts a value of the file into the result", () => {
    const result = evaluateRules(doc([el("cbc:ID", "SECRET-VALUE")]), [rule("BR-01", [1])]);
    expect(JSON.stringify(result)).not.toContain("SECRET-VALUE");
  });
});
