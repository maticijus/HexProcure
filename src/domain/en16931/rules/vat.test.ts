import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { bindEn16931 } from "@/domain/en16931/bind";
import { validateEn16931 } from "@/domain/en16931/evaluate";
import { EN16931_RULES } from "@/domain/en16931/rules";
import { VAT_RULES } from "@/domain/en16931/rules/vat";
import { countWork } from "@/domain/en16931/work.test-support";
import { loadOfficialCases, loadOfficialDocuments } from "@/lib/einvoice/en16931-official.test-support";
import { readEInvoiceXml } from "@/lib/einvoice/xml-tree";

const VAT_ID = /^BR-(S|Z|E|AE|IC|G|O|IG|IP)-\d\d$/;
const OWN = new URL("../../../lib/einvoice/__fixtures__/own-cases/vat/", import.meta.url);
const TOTAL = 587;

// Official expectations that the rules do not meet, each with the reason. Empty when every expectation passes.
const NOT_PASSED: Record<string, string> = {};

const failedIds = (bytes: Uint8Array) => new Map(validateEn16931(readEInvoiceXml(bytes)).failed.map((f) => [f.id, f.level]));

describe("EN 16931 VAT category rules on the official test files", () => {
  it("meets every official expectation of the nine VAT families", () => {
    const cases = loadOfficialCases().filter((c) => VAT_ID.test(c.ruleId));
    expect(cases).toHaveLength(TOTAL);
    const missed: string[] = [];
    let passed = 0;
    for (const c of cases) {
      const key = `${c.set}/${c.file}#${c.index} ${c.ruleId} ${c.expect}`;
      let why: string | null = null;
      try {
        const failed = failedIds(c.xml);
        const level = failed.get(c.ruleId);
        if (c.expect === "success") why = level === undefined ? null : `reported ${level}`;
        else why = level === undefined ? "not reported" : level === (c.expect === "error" ? "fatal" : "warning") ? null : `level ${level}`;
      } catch (error) {
        why = `refused: ${(error as Error).message}`;
      }
      if (why === null) passed++;
      else if (!(key in NOT_PASSED)) missed.push(`${key}: ${why}`);
    }
    const listed = Object.keys(NOT_PASSED).length;
    console.log(`EN 16931 official vat: ${passed + listed} of ${TOTAL} expectations, ${EN16931_RULES.filter((r) => VAT_ID.test(r.id)).length} rules`);
    expect(missed).toEqual([]);
  });

  it("registers the 96 rules once each", () => {
    const ids = EN16931_RULES.filter((r) => VAT_ID.test(r.id)).map((r) => r.id);
    expect(ids).toHaveLength(96);
    expect(new Set(ids).size).toBe(96);
  });

  it("reports none of the VAT rules on the 62 official whole documents", () => {
    const documents = loadOfficialDocuments();
    expect(documents).toHaveLength(62);
    const reported: string[] = [];
    for (const d of documents) {
      for (const id of failedIds(d.xml).keys()) if (VAT_ID.test(id)) reported.push(`${d.set}/${d.file} ${id}`);
    }
    expect(reported).toEqual([]);
  });
});

describe("EN 16931 VAT category rules on own cases", () => {
  const names = readdirSync(OWN).filter((f) => f.endsWith(".fail.xml")).map((f) => f.replace(".fail.xml", ""));
  it("holds a failing case with a passing twin for twelve rules", () => {
    expect(names).toHaveLength(12);
    expect(names).toContain("BR-IC-10");
  });
  for (const id of names) {
    it(`${id}: the failing case reports it and the passing twin does not`, () => {
      const fail = failedIds(readFileSync(new URL(`${id}.fail.xml`, OWN)));
      const pass = failedIds(readFileSync(new URL(`${id}.pass.xml`, OWN)));
      expect(fail.has(id)).toBe(true);
      expect(pass.has(id)).toBe(false);
    });
  }
});

describe("EN 16931 VAT category rules on a large document", () => {
  // The rules run on the bound document, so the count holds the work of the VAT rules alone.
  const workOfVat = (document: ReturnType<typeof readEInvoiceXml>, label: string) => {
    const { doc } = bindEn16931(document);
    const { result, reads, writes, steps } = countWork(doc, ["text"], () =>
      VAT_RULES.filter((rule) => rule.check(doc, document.format).length > 0).map((rule) => rule.id),
    );
    console.log(`vat work, ${label}: ${reads} text reads, ${writes} map and set writes, ${steps} array steps`);
    return { failed: result, work: reads + writes + steps };
  };

  it("checks 500 lines with 500 different rates in linear work", () => {
    const rates = Array.from({ length: 500 }, (_, i) => `${i + 1}.5`);
    const line = (rate: string, i: number) =>
      `<cac:InvoiceLine><cbc:ID>${i + 1}</cbc:ID><cbc:LineExtensionAmount currencyID="EUR">10.00</cbc:LineExtensionAmount><cac:Item><cac:ClassifiedTaxCategory><cbc:ID>S</cbc:ID><cbc:Percent>${rate}</cbc:Percent><cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme></cac:ClassifiedTaxCategory></cac:Item></cac:InvoiceLine>`;
    const sub = (rate: string) =>
      `<cac:TaxSubtotal><cbc:TaxableAmount currencyID="EUR">10.00</cbc:TaxableAmount><cbc:TaxAmount currencyID="EUR">0.00</cbc:TaxAmount><cac:TaxCategory><cbc:ID>S</cbc:ID><cbc:Percent>${rate}</cbc:Percent><cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme></cac:TaxCategory></cac:TaxSubtotal>`;
    const xml =
      `<?xml version="1.0" encoding="UTF-8"?><ubl:Invoice xmlns:ubl="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2" xmlns:cac="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2" xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2">` +
      `<cac:TaxTotal>${rates.map(sub).join("")}</cac:TaxTotal>${rates.map(line).join("")}</ubl:Invoice>`;
    const doc = readEInvoiceXml(new TextEncoder().encode(xml));
    const { failed, work } = workOfVat(doc, "500 rates");
    expect(work).toBeLessThan(100_000);
    // each breakdown matches its own line, so BR-S-08 holds for every rate; BR-S-09 reports the zero tax amounts
    expect(failed).not.toContain("BR-S-08");
  });

  it("checks one line with 2,000 tax categories of distinct code and rate in linear work", () => {
    // S1 HIGH 1: the sums once grew as codes times rates of one item (1,400 categories exhausted a 512 MiB heap).
    const codes = ["S", "Z", "E", "AE", "K", "G", "O", "L", "M"];
    const cat = (i: number) =>
      `<cac:ClassifiedTaxCategory><cbc:ID>${codes[i] ?? `X${i}`}</cbc:ID><cbc:Percent>${i + 1}.25</cbc:Percent><cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme></cac:ClassifiedTaxCategory>`;
    const xml =
      `<?xml version="1.0" encoding="UTF-8"?><ubl:Invoice xmlns:ubl="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2" xmlns:cac="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2" xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2">` +
      `<cac:InvoiceLine><cbc:ID>1</cbc:ID><cbc:LineExtensionAmount currencyID="EUR">10.00</cbc:LineExtensionAmount><cac:Item>${Array.from({ length: 2000 }, (_, i) => cat(i)).join("")}</cac:Item></cac:InvoiceLine></ubl:Invoice>`;
    const doc = readEInvoiceXml(new TextEncoder().encode(xml));
    const { work } = workOfVat(doc, "2,000 categories");
    // one bucket for each code and rate pair would be millions of writes
    expect(work).toBeLessThan(100_000);
  });
});
