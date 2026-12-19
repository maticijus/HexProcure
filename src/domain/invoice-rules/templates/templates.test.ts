import { describe, expect, it } from "vitest";
import { evaluateRules } from "../evaluate";
import { FACT_FIELDS, type InvoiceFacts, type Rule, type RuleParams } from "../model";
import { applyTemplate } from "../rule-set";
import { INVOICE_RULE_TEMPLATES } from "./index";

const KEYS = ["eu", "uk", "us"] as const;
const line = { description: "Chairs", quantity: 1, unitPriceMinor: 10000, amountMinor: null, taxRateBps: 1900 };
const facts = (patch: Partial<InvoiceFacts> = {}): InvoiceFacts => ({
  number: "INV-1",
  issueDate: "2026-12-01",
  dueDate: "2027-01-01",
  currency: "EUR",
  statedTaxMinor: 1900,
  today: "2026-12-19",
  lines: [line],
  ...patch,
});
const withLine = (patch: Record<string, unknown>) => facts({ lines: [{ ...line, ...patch }] });

type Outcome = "PASS" | "FAIL" | "NOT_CONFIGURED" | "NOT_APPLICABLE";
interface Case {
  params?: RuleParams;
  pass: InvoiceFacts;
  fail: InvoiceFacts;
  edges: [string, InvoiceFacts, Outcome][];
}

/** One case per rule that the app checks today, found by the part of the key after the template key. */
const CASES: Record<string, Case> = {
  issue_date: {
    pass: facts(),
    fail: facts({ issueDate: null }),
    edges: [["blank date", facts({ issueDate: "  " }), "FAIL"]],
  },
  invoice_number: {
    pass: facts(),
    fail: facts({ number: null }),
    edges: [["blank number", facts({ number: "   " }), "FAIL"]],
  },
  line_description: {
    pass: facts(),
    fail: withLine({ description: null }),
    edges: [["no lines", facts({ lines: [] }), "FAIL"]],
  },
  unit_price: {
    pass: facts(),
    fail: withLine({ unitPriceMinor: null }),
    edges: [["a price of zero is entered", withLine({ unitPriceMinor: 0 }), "PASS"]],
  },
  vat_rate: {
    pass: facts(),
    fail: withLine({ taxRateBps: null }),
    edges: [["a rate of zero is entered", withLine({ taxRateBps: 0 }), "PASS"]],
  },
  line_quantity_rate: {
    pass: facts(),
    fail: withLine({ taxRateBps: null }),
    edges: [["a quantity of zero is entered", withLine({ quantity: 0 }), "PASS"]],
  },
  vat_amount: {
    pass: facts(),
    fail: facts({ statedTaxMinor: null }),
    edges: [["a tax amount of zero is entered", facts({ statedTaxMinor: 0 }), "PASS"]],
  },
  due_date: { pass: facts(), fail: facts({ dueDate: null }), edges: [["empty date", facts({ dueDate: "" }), "FAIL"]] },
  tax_matches_lines: {
    pass: facts(),
    fail: facts({ statedTaxMinor: 5000 }),
    edges: [
      ["a difference equal to the tolerance", facts({ statedTaxMinor: 1905 }), "PASS"],
      ["a difference one above the tolerance", facts({ statedTaxMinor: 1906 }), "FAIL"],
      ["no tax amount entered", facts({ statedTaxMinor: null }), "NOT_APPLICABLE"],
    ],
  },
  issue_date_window: {
    pass: facts(),
    fail: facts({ issueDate: "2025-12-18" }),
    edges: [
      ["exactly 365 days old", facts({ issueDate: "2025-12-19" }), "PASS"],
      ["issued tomorrow", facts({ issueDate: "2026-12-20" }), "FAIL"],
      ["no issue date", facts({ issueDate: null }), "NOT_APPLICABLE"],
    ],
  },
  vat_total: {
    pass: facts(),
    fail: facts({ statedTaxMinor: null }),
    edges: [["a tax total of zero is entered", facts({ statedTaxMinor: 0 }), "PASS"]],
  },
  tax_amount_entered: {
    pass: facts(),
    fail: facts({ statedTaxMinor: null }),
    edges: [["a tax amount of zero is entered", facts({ statedTaxMinor: 0 }), "PASS"]],
  },
  vat_in_sterling: {
    pass: facts({ currency: "GBP" }),
    fail: facts({ currency: "EUR" }),
    edges: [["lower case code", facts({ currency: "gbp" }), "PASS"]],
  },
  vat_currency: {
    params: { currency: "EUR" },
    pass: facts(),
    fail: facts({ currency: "USD" }),
    edges: [["lower case code", facts({ currency: "eur" }), "PASS"]],
  },
  allowed_rates: {
    params: { allowedRatesBps: [2000, 500, 0] },
    pass: withLine({ taxRateBps: 2000 }),
    fail: withLine({ taxRateBps: 1900 }),
    edges: [["a line with no rate is left to the rate rule", withLine({ taxRateBps: null }), "PASS"]],
  },
};

const suffix = (r: Rule) => r.key.slice(r.key.indexOf(".") + 1);
const needsField = (r: Rule) => r.check.fields.some((f) => !FACT_FIELDS[f].held);
const outcomeOf = (rule: Rule, f: InvoiceFacts) => evaluateRules([{ ...rule, level: "WARN" }], f).results[0].outcome;

describe.each(KEYS)("template %s", (tk) => {
  const tpl = INVOICE_RULE_TEMPLATES[tk];
  const checked = tpl.rules.filter((r) => !needsField(r));
  const needing = tpl.rules.filter(needsField);

  it("is keyed by its own key and starts at version 1", () => {
    expect(tpl.key).toBe(tk);
    expect(tpl.version).toBe("1");
    expect(tpl.asOf).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it("every rule key is unique and starts with the template key", () => {
    const keys = tpl.rules.map((r) => r.key);
    expect(new Set(keys).size).toBe(keys.length);
    for (const k of keys) expect(k.startsWith(`${tk}.`)).toBe(true);
    const left = tpl.leftToUser.map((x) => x.key);
    expect(new Set(left).size).toBe(left.length);
    for (const k of left) expect(k.startsWith(`${tk}.`)).toBe(true);
    expect(new Set([...keys, ...left]).size).toBe(keys.length + left.length);
  });

  it("every LAW and GUIDANCE rule has a cite and a quote", () => {
    for (const r of tpl.rules.filter((x) => x.source.kind !== "PRACTICE")) {
      expect(r.source.cite?.trim(), r.key).toBeTruthy();
      expect(r.source.quote?.trim(), r.key).toBeTruthy();
    }
  });

  it("every PRACTICE label starts with Practice:", () => {
    for (const r of tpl.rules.filter((x) => x.source.kind === "PRACTICE"))
      expect(r.label.startsWith("Practice:"), r.key).toBe(true);
  });

  it("every rule names at least one field and has a label", () => {
    for (const r of tpl.rules) {
      expect(r.check.fields.length, r.key).toBeGreaterThan(0);
      expect(r.label.trim(), r.key).not.toBe("");
    }
  });

  it("every source has a URL, a version and a read date", () => {
    expect(tpl.sources.length).toBeGreaterThan(0);
    for (const s of tpl.sources) {
      expect(s.url).toMatch(/^https:\/\//);
      expect(s.version.trim()).not.toBe("");
      expect(s.readOn).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
  });

  it("every left-to-user entry has a text", () => {
    expect(tpl.leftToUser.length).toBeGreaterThan(0);
    for (const x of tpl.leftToUser) expect(x.text.trim(), x.key).not.toBe("");
  });

  it("a rule ships at WARN when the app holds its fields and at OFF when it needs a field", () => {
    for (const r of checked) expect(r.level, r.key).toBe("WARN");
    for (const r of needing) expect(r.level, r.key).toBe("OFF");
  });

  it("applyTemplate lowers no level of the shipped template", () => {
    const applied = applyTemplate(tpl);
    expect(applied.map((r) => r.level)).toEqual(tpl.rules.map((r) => r.level));
  });

  it("every rule that is checked today has a test case", () => {
    for (const r of checked) expect(CASES[suffix(r)], r.key).toBeDefined();
  });

  describe.each(checked.map((r) => [r.key, r] as const))("%s", (_key, rule) => {
    const c = CASES[suffix(rule)];
    const run = c.params ? { ...rule, params: { ...rule.params, ...c.params } } : rule;
    it("passes a good invoice", () => expect(outcomeOf(run, c.pass)).toBe("PASS"));
    it("fails a bad invoice", () => expect(outcomeOf(run, c.fail)).toBe("FAIL"));
    it.each(c.edges)("edge: %s", (_n, f, outcome) => expect(outcomeOf(run, f)).toBe(outcome));
  });

  describe.each(needing.map((r) => [r.key, r] as const))("%s needs a field", (_key, rule) => {
    it("is NOT_CHECKED even when switched on", () => {
      expect(outcomeOf(rule, facts())).toBe("NOT_CHECKED");
    });
  });
});

describe("shipped parameters", () => {
  const find = (tk: (typeof KEYS)[number], k: string) =>
    INVOICE_RULE_TEMPLATES[tk].rules.find((r) => r.key === `${tk}.${k}`) as Rule;

  it("the EU rate list and currency are empty until an ADMIN sets them", () => {
    expect(outcomeOf(find("eu", "allowed_rates"), facts())).toBe("NOT_CONFIGURED");
    expect(outcomeOf(find("eu", "vat_currency"), facts())).toBe("NOT_CONFIGURED");
  });

  it("the UK rate list and currency ship set", () => {
    expect(find("uk", "allowed_rates").params.allowedRatesBps).toEqual([2000, 500, 0]);
    expect(find("uk", "vat_in_sterling").params.currency).toBe("GBP");
  });

  it("the three window rules and three tolerance rules carry the starting values", () => {
    for (const tk of KEYS) {
      expect(find(tk, "issue_date_window").params).toEqual({ maxAgeDays: 365, maxFutureDays: 0 });
      expect(find(tk, "tax_matches_lines").params).toEqual({ toleranceMinor: 5 });
    }
  });

  it("no rule carries an amount threshold", () => {
    for (const tk of KEYS)
      for (const r of INVOICE_RULE_TEMPLATES[tk].rules) expect(r.params.thresholdMinor, r.key).toBeUndefined();
  });
});

describe("the US template", () => {
  it("has no rule of kind LAW", () => {
    expect(INVOICE_RULE_TEMPLATES.us.rules.filter((r) => r.source.kind === "LAW")).toEqual([]);
  });
});

describe("the three templates", () => {
  it("are exported under the keys eu, uk and us only", () => {
    expect(Object.keys(INVOICE_RULE_TEMPLATES).sort()).toEqual(["eu", "uk", "us"]);
  });

  it("hold 40 rules, 29 checked today and 11 that need a field", () => {
    const all = KEYS.flatMap((k) => INVOICE_RULE_TEMPLATES[k].rules);
    expect(all.length).toBe(40);
    expect(all.filter(needsField).length).toBe(11);
  });
});
