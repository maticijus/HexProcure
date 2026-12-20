import { describe, expect, it } from "vitest";
import { INVOICE_RULE_TEMPLATES } from "@/domain/invoice-rules/templates";
import { fromForm, paramNames, paramsText, toForm } from "./params";

const rules = Object.values(INVOICE_RULE_TEMPLATES).flatMap((t) => t.rules);

describe("params round trip", () => {
  it.each(rules.map((r) => [r.key, r] as const))("%s: toForm then fromForm returns the same params", (_k, r) => {
    const out = fromForm(r.check.kind, toForm(r.params));
    expect(out).toEqual({ ok: true, params: r.params });
  });
});

describe("paramNames", () => {
  it("lists kind parameters then the threshold pair", () => {
    expect(paramNames("issue_date_window")).toEqual(["maxAgeDays", "maxFutureDays", "thresholdMinor", "thresholdCurrency"]);
    expect(paramNames("present")).toEqual(["thresholdMinor", "thresholdCurrency"]);
  });
});

describe("paramsText", () => {
  it("is empty for no params and JSON otherwise", () => {
    expect(paramsText(undefined)).toBe("");
    expect(paramsText({})).toBe("");
    expect(paramsText({ currency: "GBP" })).toBe('{"currency":"GBP"}');
  });
});

describe("fromForm refusals", () => {
  it("refuses a non-number day count", () => {
    expect(fromForm("issue_date_window", { ...toForm({}), maxAgeDays: "x" })).toEqual({ ok: false, error: "invoice_rules.err.number" });
  });
  it("refuses a bad rate", () => {
    expect(fromForm("tax_rate_allowed", { ...toForm({}), allowedRatesBps: "abc" })).toEqual({ ok: false, error: "invoice_rules.err.rates" });
  });
});
