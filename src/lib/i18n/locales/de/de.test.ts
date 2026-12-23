import { describe, expect, it } from "vitest";
import { en, type MessageKey } from "../../en";
import { locales } from "../../index";

const de = () => locales.de.messages as Record<MessageKey, string>;

describe("German locale", () => {
  it("is registered as de, Deutsch, with every English key", () => {
    expect(locales.de?.lang).toBe("de");
    expect(locales.de.name).toBe("Deutsch");
    expect(Object.keys(de()).sort()).toEqual(Object.keys(en).sort());
  });

  // The amount and rate fields accept only a decimal point.
  it("keeps the decimal point in every typed example", () => {
    for (const [key, example] of [
      ["agent_tokens.err_amount", "500.00"],
      ["invoices.no_order_problem", "12.50"],
      ["invoices.amount_problem", "12.50"],
      ["invoices.credit_problem", "12.50"],
      ["invoices.tax_rate_problem", "7.5"],
      ["invoices.stated_tax_problem", "38.00"],
      ["invoice_rules.err.amount", "1000.00"],
    ] as const) expect(de()[key], key).toContain(example);
  });

  it("has no gender characters inside words and no curly or dash punctuation", () => {
    const bad = Object.entries(de()).filter(([, v]) => /\p{L}[*:_](in|innen)\b|\p{Ll}Innen\b|[\u2013\u2014\u2019]/u.test(v));
    expect(bad).toEqual([]);
  });

  // Wordings a review found wrong or doubled; GLOSSARY.md has the term to use.
  it("uses no retired wording", () => {
    const retired =
      /Leser\b|Prüfprotokoll|(?<![Bb]estell)[Aa]nforderung|UNGÜLTIG|für ungültig|Gutschrift erstellen|ganzer? Menge|E-Mail erreicht|Läuft aus|Speichern(\.\.\.|…)|Fatal|Kürzel/;
    expect(Object.entries(de()).filter(([, v]) => retired.test(v))).toEqual([]);
  });
});
