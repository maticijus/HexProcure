import { describe, expect, it } from "vitest";
import { INVOICE_RULE_TEMPLATES } from "@/domain/invoice-rules/templates";
import { maxLevel } from "@/domain/invoice-rules/rule-set";
import { levelReason } from "./RuleParts";
import { isStale } from "./call";

describe("levelReason", () => {
  const rules = Object.values(INVOICE_RULE_TEMPLATES).flatMap((t) => t.rules);
  it("gives a reason exactly when BLOCK is not offered", () => {
    for (const r of rules) expect(levelReason(r) === null).toBe(maxLevel(r) === "BLOCK");
  });
  it("names an unheld field before an uncorrectable one", () => {
    const r = rules.find((x) => maxLevel(x) === "OFF")!;
    expect(levelReason(r)).toMatch(/does not hold/i);
  });
});

describe("isStale", () => {
  it("is true for 404 and 409 only", () => {
    expect(isStale({ ok: false, status: 409, message: "" })).toBe(true);
    expect(isStale({ ok: false, status: 404, message: "" })).toBe(true);
    expect(isStale({ ok: false, status: 400, message: "" })).toBe(false);
    expect(isStale({ ok: true })).toBe(false);
  });
});
