import { describe, expect, it } from "vitest";
import { FACT_FIELDS, type FactField } from "../invoice-rules/model";
import { RULE_SET_LINKS, mergeCheckRows, type StoredFinding } from "./rule-set-link";

const TABLE: [FactField, string[]][] = [
  ["invoice.number", ["BR-02"]],
  ["invoice.issueDate", ["BR-03"]],
  ["invoice.currency", ["BR-05"]],
  ["line.description", ["BR-25"]],
  ["line.quantity", ["BR-22"]],
  ["line.unitPriceMinor", ["BR-26"]],
  ["line.taxRateBps", ["BR-S-05", "BR-Z-05", "BR-E-05", "BR-AE-05", "BR-IC-05", "BR-G-05", "BR-O-05", "BR-IG-05", "BR-IP-05"]],
  ["invoice.statedTaxMinor", ["BR-CO-14"]],
  ["supplier.taxId", ["BR-CO-09", "BR-CO-26"]],
];

const finding = (id: string, extra: Partial<StoredFinding> = {}): StoredFinding => ({ id, level: "fatal", count: 1, ...extra });
const result = (key: string, fields: FactField[], extra: object = {}) => ({ key, level: "BLOCK" as const, label: `label ${key}`, fields, ...extra });

describe("link table", () => {
  it.each(TABLE)("%s links to its rule ids", (field, ids) => {
    expect(RULE_SET_LINKS[field]).toEqual(ids);
  });
  it("holds no other field", () => {
    expect(Object.keys(RULE_SET_LINKS).sort()).toEqual(TABLE.map(([f]) => f).sort());
    for (const field of Object.keys(RULE_SET_LINKS)) expect(field in FACT_FIELDS).toBe(true);
  });
});

describe("mergeCheckRows", () => {
  it.each(TABLE.filter(([, ids]) => ids.length > 0))("a result on %s and a finding of its rule are one row", (field, ids) => {
    const rows = mergeCheckRows([result("r1", [field], { lines: [2] })], [finding(ids[ids.length - 1])]);
    expect(rows).toEqual([
      { sources: ["RULE_SET", "FILE_CHECK"], key: "r1", ruleIds: [ids[ids.length - 1]], level: "BLOCK", label: "label r1", lines: [2] },
    ]);
  });

  it("a rule set result with no finding stays a rule set row", () => {
    expect(mergeCheckRows([result("r1", ["invoice.number"])], [])).toEqual([
      { sources: ["RULE_SET"], key: "r1", ruleIds: [], level: "BLOCK", label: "label r1" },
    ]);
  });

  it("a finding no result links to is a file row with its sentence, else its id", () => {
    const rows = mergeCheckRows([], [finding("BR-01", { sentence: "A sentence.", lines: [4, 9] }), finding("BR-CO-15", { level: "warning" })]);
    expect(rows).toEqual([
      { sources: ["FILE_CHECK"], ruleIds: ["BR-01"], level: "fatal", label: "A sentence.", lines: [4, 9] },
      { sources: ["FILE_CHECK"], ruleIds: ["BR-CO-15"], level: "warning", label: "BR-CO-15" },
    ]);
  });

  it("a finding of a field the result does not hold stays its own row", () => {
    const rows = mergeCheckRows([result("r1", ["invoice.number"])], [finding("BR-03")]);
    expect(rows.map((r) => r.sources)).toEqual([["RULE_SET"], ["FILE_CHECK"]]);
  });

  it("two linked findings join one result row in finding order; a result with several fields joins all of them", () => {
    const rows = mergeCheckRows([result("r1", ["invoice.number", "invoice.currency"])], [finding("BR-02"), finding("BR-05"), finding("BR-09")]);
    expect(rows).toEqual([
      { sources: ["RULE_SET", "FILE_CHECK"], key: "r1", ruleIds: ["BR-02", "BR-05"], level: "BLOCK", label: "label r1" },
      { sources: ["FILE_CHECK"], ruleIds: ["BR-09"], level: "fatal", label: "BR-09" },
    ]);
  });

  it("a finding linked to two results joins the first and is not shown twice", () => {
    const rows = mergeCheckRows([result("a", ["invoice.number"]), result("b", ["invoice.number"])], [finding("BR-02")]);
    expect(rows.map((r) => [r.key, r.sources])).toEqual([["a", ["RULE_SET", "FILE_CHECK"]], ["b", ["RULE_SET"]]]);
  });

  it("a result on a field with no link stays a rule set row", () => {
    const rows = mergeCheckRows([result("r1", ["invoice.dueDate"])], [finding("BR-02")]);
    expect(rows.map((r) => r.sources)).toEqual([["RULE_SET"], ["FILE_CHECK"]]);
  });

  it("does not change its input", () => {
    const results = [result("r1", ["invoice.number"])];
    const findings = [finding("BR-02")];
    const before = JSON.stringify([results, findings]);
    mergeCheckRows(results, findings);
    expect(JSON.stringify([results, findings])).toBe(before);
  });
});
