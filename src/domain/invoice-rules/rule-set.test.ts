import { describe, expect, it } from "vitest";
import type { Rule, RuleTemplate } from "./model";
import { applyTemplate, diffFromTemplate, maxLevel, parseRuleEdit, resetAll, resetRule } from "./rule-set";

const src = { kind: "PRACTICE" as const, cite: "fixture", quote: "fixture" };
const mk = (key: string, fields: Rule["check"]["fields"], over: Partial<Rule> = {}): Rule => ({
  key,
  check: { kind: "present", fields },
  level: "WARN",
  params: {},
  label: `Label ${key}`,
  source: src,
  ...over,
});
const template = (rules: Rule[]): RuleTemplate => ({
  key: "eu",
  version: "1",
  asOf: "2026-12-01",
  title: "Fixture",
  sources: [{ title: "t", url: "https://example.org", version: "1", readOn: "2026-12-01" }],
  rules,
  leftToUser: [],
});
const fixable = mk("due", ["invoice.dueDate"], { level: "BLOCK" });
const tax = mk("tax", ["invoice.statedTaxMinor"], {
  level: "BLOCK",
  check: { kind: "tax_matches_lines", fields: ["invoice.statedTaxMinor"] },
});
const unheld = mk("supply", ["invoice.supplyDate"], { level: "BLOCK" });
const tpl = template([fixable, tax, unheld]);

const ok = (input: unknown, cur: Rule) => {
  const r = parseRuleEdit(input, cur);
  if (!r.ok) throw new Error(JSON.stringify(r.errors));
  return r.rule;
};
const errs = (input: unknown, cur: Rule) => {
  const r = parseRuleEdit(input, cur);
  if (r.ok) throw new Error("expected errors");
  return r.errors.map((e) => `${e.field}: ${e.message}`).join("\n");
};

describe("maxLevel and applyTemplate", () => {
  it("maxLevel follows held and fixable", () => {
    expect(maxLevel(fixable)).toBe("BLOCK");
    expect(maxLevel(tax)).toBe("WARN");
    expect(maxLevel(unheld)).toBe("OFF");
    expect(maxLevel(mk("m", ["invoice.dueDate", "invoice.number"]))).toBe("WARN");
    expect(maxLevel(mk("m", ["invoice.dueDate", "supplier.taxId"]))).toBe("OFF");
  });

  it("applyTemplate lowers each level to maxLevel and copies", () => {
    const rules = applyTemplate(tpl);
    expect(rules.map((r) => r.level)).toEqual(["BLOCK", "WARN", "OFF"]);
    expect(tpl.rules[1].level).toBe("BLOCK");
    expect(rules[0]).not.toBe(tpl.rules[0]);
  });

  it("a template rule without a field is refused", () => {
    expect(() => applyTemplate(template([mk("x", [])]))).toThrow();
    expect(errs({ level: "OFF" }, mk("x", []))).toContain("field");
  });
});

describe("parseRuleEdit", () => {
  it("accepts level, params and label", () => {
    const r = ok({ level: "OFF", label: " New label ", params: {} }, fixable);
    expect([r.level, r.label]).toEqual(["OFF", "New label"]);
  });

  it("BLOCK is refused for a field that cannot be corrected", () => {
    const cur = mk("num", ["invoice.number"]);
    expect(errs({ level: "BLOCK" }, cur)).toContain("invoice.number");
  });

  it("the tax comparison cannot be raised to BLOCK because the stated tax cannot be corrected", () => {
    expect(errs({ level: "BLOCK" }, { ...tax, level: "WARN" })).toContain("invoice.statedTaxMinor");
  });

  it("a field that is not held allows OFF only", () => {
    expect(errs({ level: "WARN" }, unheld)).toContain("supplyDate");
    expect(ok({ level: "OFF" }, unheld).level).toBe("OFF");
  });

  it("an unknown level is refused", () => {
    expect(errs({ level: "LOUD" }, fixable)).toContain("level");
  });

  it("an unknown member is refused", () => {
    expect(errs({ color: "red" }, fixable)).toContain("color");
    expect(errs("x", fixable)).toContain("object");
    expect(errs(null, fixable)).toContain("object");
  });

  it("an unknown parameter is refused", () => {
    expect(errs({ params: { speed: 3 } }, fixable)).toContain("speed");
  });

  it("an edit cannot change key, check or source", () => {
    expect(errs({ key: "z" }, fixable)).toContain("key");
    expect(errs({ check: { kind: "format", fields: [] } }, fixable)).toContain("check");
    expect(errs({ source: src }, fixable)).toContain("source");
    const r = ok({ label: "Other" }, fixable);
    expect([r.key, r.check, r.source]).toEqual([fixable.key, fixable.check, fixable.source]);
  });

  it("label limits", () => {
    expect(ok({ label: "a".repeat(200) }, fixable).label).toHaveLength(200);
    expect(errs({ label: "   " }, fixable)).toContain("label");
    expect(errs({ label: "a\u0007b" }, fixable)).toContain("label");
    expect(errs({ label: 5 }, fixable)).toContain("label");
  });

  it("a label of 201 characters is refused", () => {
    expect(errs({ label: "a".repeat(201) }, fixable)).toContain("label");
  });

  it("threshold limits", () => {
    const t = (params: unknown) => errs({ params }, fixable);
    expect(ok({ params: { thresholdMinor: 0, thresholdCurrency: "EUR" } }, fixable).params.thresholdMinor).toBe(0);
    expect(t({ thresholdMinor: 10 })).toContain("thresholdCurrency");
    expect(t({ thresholdCurrency: "EUR" })).toContain("thresholdMinor");
    expect(t({ thresholdMinor: -1, thresholdCurrency: "EUR" })).toContain("thresholdMinor");
    expect(t({ thresholdMinor: 1_000_000_000_001, thresholdCurrency: "EUR" })).toContain("thresholdMinor");
    expect(t({ thresholdMinor: 1.5, thresholdCurrency: "EUR" })).toContain("thresholdMinor");
    expect(t({ thresholdMinor: 1, thresholdCurrency: "eur" })).toContain("thresholdCurrency");
  });

  it("per-kind parameters", () => {
    const rates = mk("r", ["line.taxRateBps"], { check: { kind: "tax_rate_allowed", fields: ["line.taxRateBps"] } });
    expect(ok({ params: { allowedRatesBps: [0, 1900] } }, rates).params.allowedRatesBps).toEqual([0, 1900]);
    expect(errs({ params: { allowedRatesBps: [1900, 1900] } }, rates)).toContain("allowedRatesBps");
    expect(errs({ params: { allowedRatesBps: [10001] } }, rates)).toContain("allowedRatesBps");
    expect(errs({ params: { allowedRatesBps: Array.from({ length: 21 }, (_, i) => i) } }, rates)).toContain("allowedRatesBps");
    expect(errs({ params: { toleranceMinor: 1 } }, rates)).toContain("toleranceMinor");

    const tol = { ...tax, level: "WARN" as const };
    expect(ok({ params: { toleranceMinor: 1_000_000 } }, tol).params.toleranceMinor).toBe(1_000_000);
    expect(errs({ params: { toleranceMinor: 1_000_001 } }, tol)).toContain("toleranceMinor");

    const win = mk("w", ["invoice.issueDate"], { check: { kind: "issue_date_window", fields: ["invoice.issueDate"] } });
    expect(ok({ params: { maxAgeDays: 3650, maxFutureDays: 0 } }, win).params.maxAgeDays).toBe(3650);
    expect(errs({ params: { maxAgeDays: 3651 } }, win)).toContain("maxAgeDays");
    expect(errs({ params: { maxFutureDays: -1 } }, win)).toContain("maxFutureDays");

    const cur = mk("c", ["invoice.currency"], { check: { kind: "currency_is", fields: ["invoice.currency"] } });
    expect(ok({ params: { currency: "GBP" } }, cur).params.currency).toBe("GBP");
    expect(errs({ params: { currency: "GB" } }, cur)).toContain("currency");

    const fmt = mk("f", ["invoice.number"], { check: { kind: "format", fields: ["invoice.number"] } });
    expect(ok({ params: { idFormat: { prefixes: ["", "AB"], digits: 20 } } }, fmt).params.idFormat?.digits).toBe(20);
    expect(errs({ params: { idFormat: { prefixes: ["abc"] } } }, fmt)).toContain("prefixes");
    expect(errs({ params: { idFormat: { prefixes: ["ABCDE"] } } }, fmt)).toContain("prefixes");
    expect(errs({ params: { idFormat: { prefixes: Array.from({ length: 41 }, () => "A") } } }, fmt)).toContain("prefixes");
    expect(errs({ params: { idFormat: { prefixLetters: 0 } } }, fmt)).toContain("prefixLetters");
    expect(errs({ params: { idFormat: { digits: 21 } } }, fmt)).toContain("digits");
    expect(errs({ params: { idFormat: { shape: 1 } } }, fmt)).toContain("shape");
  });
});

describe("diff and reset", () => {
  const installed = applyTemplate(tpl);

  it("an untouched set has no diff", () => {
    expect(diffFromTemplate(installed, tpl)).toEqual({ changed: [], missing: [], extra: [] });
  });

  it("the diff names a changed level with the template value", () => {
    const edited = installed.map((r) => (r.key === "due" ? { ...r, level: "OFF" as const } : r));
    const d = diffFromTemplate(edited, tpl);
    expect(d.changed).toEqual([{ key: "due", members: { level: "BLOCK" } }]);
  });

  it("the diff names changed params and label, and missing and extra keys", () => {
    const edited = [
      { ...installed[0], label: "Mine", params: { maxAgeDays: 3 } },
      installed[1],
      mk("own", ["invoice.number"]),
    ];
    const d = diffFromTemplate(edited, tpl);
    expect(d.changed).toEqual([{ key: "due", members: { params: {}, label: "Label due" } }]);
    expect(d.missing).toEqual(["supply"]);
    expect(d.extra).toEqual(["own"]);
  });

  it("params with the same content in another key order are not a change", () => {
    const a = template([mk("p", ["invoice.dueDate"], { params: { thresholdMinor: 1, thresholdCurrency: "EUR" } })]);
    const b = [mk("p", ["invoice.dueDate"], { params: { thresholdCurrency: "EUR", thresholdMinor: 1 } })];
    expect(diffFromTemplate(b, a).changed).toEqual([]);
  });

  it("reset returns the template rule and leaves the input untouched", () => {
    const edited = installed.map((r) => (r.key === "due" ? { ...r, level: "OFF" as const, label: "Mine" } : r));
    const snapshot = JSON.stringify(edited);
    const out = resetRule(edited, tpl, "due");
    expect(out[0]).toEqual(installed[0]);
    expect(out).not.toBe(edited);
    expect(JSON.stringify(edited)).toBe(snapshot);
  });

  it("reset puts back a rule the set lacks and ignores a key the template lacks", () => {
    expect(resetRule([], tpl, "tax").map((r) => r.key)).toEqual(["tax"]);
    expect(resetRule(installed, tpl, "nope")).toEqual(installed);
  });

  it("a null quote and a null cite survive apply, diff and reset", () => {
    const nullQuote = mk("n", ["invoice.dueDate"], { source: { kind: "PRACTICE", cite: null, quote: null } });
    const t = { ...template([nullQuote]), leftToUser: [{ key: "k", text: "t", cite: null }] };
    const rules = applyTemplate(t);
    expect(rules[0].source.quote).toBeNull();
    expect(rules[0].source.cite).toBeNull();
    expect(diffFromTemplate(rules, t).changed).toEqual([]);
    expect(resetRule([], t, "n")[0].source.quote).toBeNull();
    expect(ok({ label: "Mine" }, rules[0]).source.quote).toBeNull();
  });

  it("resetAll returns a fresh copy of the template rules", () => {
    const all = resetAll(tpl);
    expect(all).toEqual(installed);
    all[0].label = "x";
    expect(tpl.rules[0].label).toBe("Label due");
  });
});
