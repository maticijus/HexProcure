import { describe, expect, it } from "vitest";
import { evaluateRules } from "./evaluate";
import type { InvoiceFacts, Rule } from "./model";

const line = { description: "Chairs", quantity: 1, unitPriceMinor: 10000, amountMinor: null, taxRateBps: 1900 };
const facts = (patch: Partial<InvoiceFacts> = {}): InvoiceFacts => ({
  number: "INV-1",
  issueDate: "2026-12-01",
  dueDate: null,
  currency: "EUR",
  statedTaxMinor: 1900,
  today: "2026-12-19",
  lines: [line],
  ...patch,
});
const rule = (patch: Partial<Rule> & { key: string }): Rule => ({
  check: { kind: "present", fields: ["invoice.dueDate"] },
  level: "WARN",
  params: {},
  label: "Due date is set",
  source: { kind: "PRACTICE", cite: "fixture", quote: "fixture" },
  ...patch,
});

describe("evaluateRules", () => {
  it("a rule that is OFF gives no result", () => {
    const r = evaluateRules([rule({ key: "a", level: "OFF" })], facts());
    expect(r.results).toEqual([]);
    expect(r.failed).toEqual([]);
    expect(r.blocked).toBe(false);
  });

  it("a rule that needs a field is NOT_CHECKED whatever its level", () => {
    const r = evaluateRules(
      [rule({ key: "a", level: "BLOCK", check: { kind: "present", fields: ["invoice.supplyDate"] } })],
      facts(),
    );
    expect(r.results[0].outcome).toBe("NOT_CHECKED");
    expect(r.failed).toEqual([]);
    expect(r.blocked).toBe(false);
  });

  it("a failed WARN rule does not block and a failed BLOCK rule does", () => {
    expect(evaluateRules([rule({ key: "a" })], facts()).blocked).toBe(false);
    const r = evaluateRules([rule({ key: "a" }), rule({ key: "b", level: "BLOCK", label: "B" })], facts());
    expect(r.failed.map((f) => [f.key, f.level, f.label])).toEqual([
      ["a", "WARN", "Due date is set"],
      ["b", "BLOCK", "B"],
    ]);
    expect(r.blocked).toBe(true);
  });

  it("a passing rule gives a PASS result and no failure", () => {
    const r = evaluateRules([rule({ key: "a", check: { kind: "present", fields: ["invoice.number"] } })], facts());
    expect(r.results.map((x) => x.outcome)).toEqual(["PASS"]);
    expect(r.failed).toEqual([]);
  });

  it("failed rules carry their line numbers", () => {
    const r = evaluateRules(
      [rule({ key: "a", check: { kind: "each_line_present", fields: ["line.description"] } })],
      facts({ lines: [line, { ...line, description: null }] }),
    );
    expect(r.failed[0].lines).toEqual([2]);
  });

  it("an invoice below the threshold is NOT_APPLICABLE", () => {
    const r = evaluateRules([rule({ key: "a", params: { thresholdMinor: 50000, thresholdCurrency: "EUR" } })], facts());
    expect(r.results[0].outcome).toBe("NOT_APPLICABLE");
  });

  it("an invoice at the threshold runs the rule", () => {
    const r = evaluateRules([rule({ key: "a", params: { thresholdMinor: 11900, thresholdCurrency: "EUR" } })], facts());
    expect(r.results[0].outcome).toBe("FAIL");
  });

  it("the net decides when the gross is unknown", () => {
    const f = facts({ lines: [{ ...line, taxRateBps: null }] });
    const r = evaluateRules([rule({ key: "a", params: { thresholdMinor: 10001, thresholdCurrency: "EUR" } })], f);
    expect(r.results[0].outcome).toBe("NOT_APPLICABLE");
  });

  it("a threshold in another currency does not skip the rule", () => {
    const r = evaluateRules(
      [rule({ key: "a", params: { thresholdMinor: 1_000_000, thresholdCurrency: "USD" } })],
      facts(),
    );
    expect(r.results[0].outcome).toBe("FAIL");
  });

  it("the threshold needs both members", () => {
    const r = evaluateRules([rule({ key: "a", params: { thresholdMinor: 1_000_000 } })], facts());
    expect(r.results[0].outcome).toBe("FAIL");
  });
});
