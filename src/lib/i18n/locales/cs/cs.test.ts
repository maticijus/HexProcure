import { describe, expect, it } from "vitest";
import { locales } from "../../index";

const m = (key: string) => (locales.cs.messages as Record<string, string>)[key];

describe("Czech locale", () => {
  it("is registered as cs with its own name", () => {
    expect(locales.cs?.lang).toBe("cs");
    expect(locales.cs?.name).toBe("Čeština");
  });

  it("keeps the decimal point in the example amounts", () => {
    const examples: [string, string][] = [
      ["agent_tokens.err_amount", "500.00"],
      ["invoices.no_order_problem", "12.50"],
      ["invoices.amount_problem", "12.50"],
      ["invoices.credit_problem", "12.50"],
      ["invoices.tax_rate_problem", "7.5"],
      ["invoices.stated_tax_problem", "38.00"],
      ["invoice_rules.err.amount", "1000.00"],
      ["sourcing.price_placeholder", "0.00"],
    ];
    for (const [key, example] of examples) expect(m(key), key).toContain(example);
  });

  it("names a button or a level in a sentence as the page shows it", () => {
    const refs: [string, string][] = [
      ["invoices.rule_check_blocked", "invoice_rules.level.BLOCK"],
      ["admin.users_password_hint", "admin.users_send_invitation"],
      ["contracts.only_notes_and_owner", "contracts.renew"],
    ];
    for (const [sentence, label] of refs) expect(m(sentence), sentence).toContain(m(label));
  });

  it("never words withdraw like download", () => {
    const keys = Object.keys(locales.cs.messages);
    const withdraw = keys.filter((k) => /withdraw/i.test(k));
    const downloads = ["invoices.payments_download", "analytics.aging_download"].map((k) => m(k).split(" ")[0].toLowerCase()).concat("staž");
    expect(withdraw.length).toBeGreaterThan(0);
    for (const key of withdraw) for (const word of downloads) expect(m(key).toLowerCase(), key).not.toContain(word);
  });

  it("asks for a whole number, not for the whole quantity", () => {
    for (const key of ["invoices.no_order_problem", "invoices.credit_problem"]) expect(m(key), key).toContain("celé číslo");
  });
});
