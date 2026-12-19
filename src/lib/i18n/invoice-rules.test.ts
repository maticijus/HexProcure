import { describe, expect, it } from "vitest";
import { en } from "./en";
import { locales } from "./index";
import { FACT_FIELDS } from "@/domain/invoice-rules/model";

describe("invoice rules catalog", () => {
  it("the pirate disclaimer is the English sentence", () => {
    expect(en["invoice_rules.disclaimer"]).toMatch(/not tax or legal advice/);
    expect(locales.pirate.messages["invoice_rules.disclaimer"]).toBe(en["invoice_rules.disclaimer"]);
  });

  it("the disclaimer holds no apostrophe, ampersand or angle bracket", () => {
    expect(en["invoice_rules.disclaimer"]).not.toMatch(/['\u2019&<>]/);
  });

  it("every level, source kind, outcome and fact field has a name", () => {
    const keys = [
      ...["OFF", "WARN", "BLOCK"].map((l) => `invoice_rules.level.${l}`),
      ...["LAW", "GUIDANCE", "PRACTICE"].map((k) => `invoice_rules.source.${k}`),
      ...["PASS", "FAIL", "NOT_CONFIGURED", "NOT_APPLICABLE", "NOT_CHECKED"].map((o) => `invoice_rules.outcome.${o}`),
      ...Object.keys(FACT_FIELDS).map((f) => `invoice_rules.field.${f}`),
    ];
    for (const k of keys) {
      expect((en as Record<string, string>)[k], k).toBeTruthy();
      expect((locales.pirate.messages as Record<string, string>)[k], k).toBeTruthy();
    }
  });
});
