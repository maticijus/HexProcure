import { describe, expect, it } from "vitest";
import { CHECKS } from "./checks";
import type { CheckKind, FactField, InvoiceFacts, RuleParams } from "./model";

const line = { description: "Chairs", quantity: 1, unitPriceMinor: 10000, amountMinor: null, taxRateBps: 1900 };
const base: InvoiceFacts = {
  number: "INV-2026-001",
  issueDate: "2026-12-01",
  dueDate: "2026-12-31",
  currency: "EUR",
  statedTaxMinor: 1900,
  today: "2026-12-19",
  lines: [line],
};
const facts = (patch: Partial<InvoiceFacts>): InvoiceFacts => ({ ...base, ...patch });

type Row = [string, CheckKind, FactField[], RuleParams, InvoiceFacts, string, number[]?];
const rows: Row[] = [
  ["present passes", "present", ["invoice.number", "invoice.dueDate"], {}, base, "PASS"],
  ["present fails on a null field", "present", ["invoice.dueDate"], {}, facts({ dueDate: null }), "FAIL"],
  ["present: a text empty after trim is not set", "present", ["invoice.number"], {}, facts({ number: "  \t " }), "FAIL"],
  ["each_line_present passes", "each_line_present", ["line.description"], {}, base, "PASS"],
  [
    "each_line_present names failing lines from 1",
    "each_line_present",
    ["line.description", "line.taxRateBps"],
    {},
    facts({ lines: [line, { ...line, description: " " }, { ...line, taxRateBps: null }] }),
    "FAIL",
    [2, 3],
  ],
  ["each_line_present: no lines fails", "each_line_present", ["line.description"], {}, facts({ lines: [] }), "FAIL"],
  ["rate list passes", "tax_rate_allowed", ["line.taxRateBps"], { allowedRatesBps: [1900, 0] }, base, "PASS"],
  [
    "rate list fails and names the line",
    "tax_rate_allowed",
    ["line.taxRateBps"],
    { allowedRatesBps: [700] },
    facts({ lines: [{ ...line, taxRateBps: 700 }, line] }),
    "FAIL",
    [2],
  ],
  ["an empty rate list is NOT_CONFIGURED", "tax_rate_allowed", ["line.taxRateBps"], { allowedRatesBps: [] }, base, "NOT_CONFIGURED"],
  ["a missing rate list is NOT_CONFIGURED", "tax_rate_allowed", ["line.taxRateBps"], {}, base, "NOT_CONFIGURED"],
  [
    "a line without a rate is skipped by the rate list",
    "tax_rate_allowed",
    ["line.taxRateBps"],
    { allowedRatesBps: [1900] },
    facts({ lines: [line, { ...line, taxRateBps: null }] }),
    "PASS",
  ],
  ["format: prefix and digits pass", "format", ["invoice.number"], { idFormat: { prefixes: ["INV"], digits: 7 } }, facts({ number: "inv-2026.001" }), "PASS"],
  ["format: wrong prefix fails", "format", ["invoice.number"], { idFormat: { prefixes: ["RE"], digits: 7 } }, base, "FAIL"],
  ["format: wrong digit count fails", "format", ["invoice.number"], { idFormat: { prefixes: ["INV"], digits: 6 } }, base, "FAIL"],
  ["format: empty prefix means digits only", "format", ["invoice.number"], { idFormat: { prefixes: [""], digits: 4 } }, facts({ number: "2026" }), "PASS"],
  ["format: prefixLetters", "format", ["invoice.number"], { idFormat: { prefixLetters: 2, digits: 3 } }, facts({ number: "AB 123" }), "PASS"],
  ["format: prefixLetters rejects a digit in the letters", "format", ["invoice.number"], { idFormat: { prefixLetters: 2, digits: 3 } }, facts({ number: "A1123" }), "FAIL"],
  ["format: prefixLetters refuses a value shorter than the letter count", "format", ["invoice.number"], { idFormat: { prefixLetters: 2 } }, facts({ number: "A" }), "FAIL"],
  ["format: an empty prefixes list is NOT_CONFIGURED", "format", ["invoice.number"], { idFormat: { prefixes: [] } }, base, "NOT_CONFIGURED"],
  ["format: an empty prefixes list leaves digits to decide", "format", ["invoice.number"], { idFormat: { prefixes: [], digits: 4 } }, facts({ number: "2026" }), "PASS"],
  ["format: a missing value is NOT_APPLICABLE", "format", ["invoice.number"], { idFormat: { digits: 3 } }, facts({ number: null }), "NOT_APPLICABLE"],
  ["format: a missing idFormat is NOT_CONFIGURED", "format", ["invoice.number"], {}, base, "NOT_CONFIGURED"],
  ["currency matches", "currency_is", ["invoice.currency"], { currency: "EUR" }, base, "PASS"],
  ["currency differs", "currency_is", ["invoice.currency"], { currency: "GBP" }, base, "FAIL"],
  ["currency not set is NOT_CONFIGURED", "currency_is", ["invoice.currency"], {}, base, "NOT_CONFIGURED"],
  ["tax equals lines", "tax_matches_lines", ["invoice.statedTaxMinor"], {}, base, "PASS"],
  ["the tax difference outside zero tolerance fails", "tax_matches_lines", ["invoice.statedTaxMinor"], {}, facts({ statedTaxMinor: 1905 }), "FAIL"],
  ["the tax difference inside the tolerance passes", "tax_matches_lines", ["invoice.statedTaxMinor"], { toleranceMinor: 5 }, facts({ statedTaxMinor: 1895 }), "PASS"],
  ["tax: no stated tax is NOT_APPLICABLE", "tax_matches_lines", ["invoice.statedTaxMinor"], {}, facts({ statedTaxMinor: null }), "NOT_APPLICABLE"],
  [
    "tax: a line without a rate is NOT_APPLICABLE",
    "tax_matches_lines",
    ["invoice.statedTaxMinor"],
    {},
    facts({ lines: [{ ...line, taxRateBps: null }] }),
    "NOT_APPLICABLE",
  ],
  ["a recent issue date passes the window", "issue_date_window", ["invoice.issueDate"], { maxAgeDays: 30, maxFutureDays: 0 }, base, "PASS"],
  ["an old issue date fails the window", "issue_date_window", ["invoice.issueDate"], { maxAgeDays: 30 }, facts({ issueDate: "2026-10-01" }), "FAIL"],
  ["an issue date in the future fails the window", "issue_date_window", ["invoice.issueDate"], { maxFutureDays: 0 }, facts({ issueDate: "2026-12-20" }), "FAIL"],
  ["the window edge day passes", "issue_date_window", ["invoice.issueDate"], { maxAgeDays: 18, maxFutureDays: 1 }, facts({ issueDate: "2026-12-01" }), "PASS"],
  ["window: neither limit is NOT_CONFIGURED", "issue_date_window", ["invoice.issueDate"], {}, base, "NOT_CONFIGURED"],
  ["window: an issue date with a time is NOT_APPLICABLE", "issue_date_window", ["invoice.issueDate"], { maxAgeDays: 30 }, facts({ issueDate: "2010-01-01T00:00:00Z" }), "NOT_APPLICABLE"],
  ["window: a text that is not a date is NOT_APPLICABLE", "issue_date_window", ["invoice.issueDate"], { maxAgeDays: 30 }, facts({ issueDate: "last week" }), "NOT_APPLICABLE"],
  ["window: a day that does not exist is NOT_APPLICABLE", "issue_date_window", ["invoice.issueDate"], { maxAgeDays: 30 }, facts({ issueDate: "2026-02-30" }), "NOT_APPLICABLE"],
  ["window: no issue date is NOT_APPLICABLE", "issue_date_window", ["invoice.issueDate"], { maxAgeDays: 5 }, facts({ issueDate: null }), "NOT_APPLICABLE"],
];

describe("checks", () => {
  it.each(rows)("%s", (_name, kind, fields, params, f, outcome, lines) => {
    const r = CHECKS[kind](fields, params, f);
    expect(r.outcome).toBe(outcome);
    if (lines) expect(r.lines).toEqual(lines);
  });

  it.each(["2026-12-19T10:00:00.000Z", "19.12.2026", "", "2026-13-01"])("window: a bad today (%s) throws", (today) => {
    expect(() => CHECKS.issue_date_window(["invoice.issueDate"], { maxAgeDays: 30 }, facts({ today }))).toThrow();
  });

  it("a format parameter is never turned into a regular expression", () => {
    const p = { idFormat: { prefixes: [".*"] } };
    expect(CHECKS.format(["invoice.number"], p, base).outcome).toBe("FAIL");
    expect(CHECKS.format(["invoice.number"], p, facts({ number: "*1" })).outcome).toBe("FAIL");
    const star = { idFormat: { prefixes: ["A*"], digits: 1 } };
    expect(CHECKS.format(["invoice.number"], star, facts({ number: "A*1" })).outcome).toBe("PASS");
    expect(CHECKS.format(["invoice.number"], star, facts({ number: "AAA1" })).outcome).toBe("FAIL");
  });
});
