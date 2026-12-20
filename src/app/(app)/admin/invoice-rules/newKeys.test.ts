import { describe, expect, it } from "vitest";
import type { Rule } from "@/domain/invoice-rules/model";
import { newKeys } from "./newKeys";

const rule = (key: string, level: Rule["level"] = "WARN", fields: Rule["check"]["fields"] = ["invoice.number"]): Rule => ({
  key,
  check: { kind: "present", fields },
  level,
  params: {},
  label: key,
  source: { kind: "PRACTICE", cite: null, quote: null },
});
const set = (rules: Rule[], missing: string[] = []) => ({ rules, diff: { missing } });

describe("newKeys", () => {
  it("names a rule the set lacks", () => {
    expect(newKeys(set([rule("a")], ["b"]), { rules: [rule("a"), rule("b")] })).toEqual(["b"]);
  });
  it("names a rule whose check changed", () => {
    expect(newKeys(set([rule("a")]), { rules: [rule("a", "WARN", ["invoice.currency"])] })).toEqual(["a"]);
  });
  it("names a rule the template raised from OFF to WARN", () => {
    expect(newKeys(set([rule("a", "OFF")]), { rules: [rule("a", "WARN")] })).toEqual(["a"]);
  });
  it("does not name a rule the admin raised above the template", () => {
    expect(newKeys(set([rule("a", "BLOCK")]), { rules: [rule("a", "WARN")] })).toEqual([]);
  });
  it("names nothing when the set matches", () => {
    expect(newKeys(set([rule("a")]), { rules: [rule("a")] })).toEqual([]);
  });
});
