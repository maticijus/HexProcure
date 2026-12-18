import { describe, expect, it } from "vitest";
import { buildPain001, type Pain001Input } from "@/domain/pain001";
import { validatePain001 } from "./xsd-check";

// Invented IBANs: check digits computed here, bank code part all zeros.
function iban(bban: string, country = "DE"): string {
  const n = (bban + country + "00").replace(/[A-Z]/g, (c) => String(c.charCodeAt(0) - 55));
  let r = 0;
  for (const d of n) r = (r * 10 + Number(d)) % 97;
  return country + String(98 - r).padStart(2, "0") + bban;
}

const input: Pain001Input = {
  messageId: "MSG20261218",
  createdAt: "2026-12-18T10:00:00Z",
  executionDate: "2026-12-21",
  debtor: { name: "Invented Buyer GmbH", iban: iban("000000000000000001") },
  payments: [
    { endToEndId: "INV1", amountMinor: 123456789, creditorName: "Alpha Parts", creditorIban: iban("000000000000000002"), remittance: "Invoice 1" },
    { endToEndId: "INV2", amountMinor: 1, creditorName: "Evil</Nm><X/> & \"Ł\" \u0007 日本 \u{1F600}", creditorIban: iban("000000000000000003", "AT"), remittance: "a<b>c &amp; \u0000 \u20AC" },
    { endToEndId: "INV3", amountMinor: 99_999_999_999, creditorName: "Gamma", creditorIban: iban("000000000000000004", "NL"), remittance: "" },
  ],
};

describe("pain.001.001.09 schema check", () => {
  it("a built file validates against the ISO 20022 pain.001.001.09 schema", () => {
    expect(validatePain001(buildPain001(input))).toEqual({ valid: true, exitCode: 0 });
  });

  it("a file with a mandatory element removed fails the schema check", () => {
    const xml = buildPain001(input).replace(/<PmtMtd>TRF<\/PmtMtd>/, "");
    expect(xml).not.toContain("PmtMtd");
    const r = validatePain001(xml);
    expect(r.valid).toBe(false);
    expect(r.exitCode).not.toBe(0);
  });

  it("a missing xmllint binary throws and names the package", () => {
    expect(() => validatePain001(buildPain001(input), "xmllint-binary-that-does-not-exist")).toThrow(/xmllint is required \(package libxml2-utils\)/);
  });
});
