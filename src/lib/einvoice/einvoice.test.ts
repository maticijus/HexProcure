import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { mapEInvoice } from "@/domain/einvoice";
import { readEInvoiceXml } from "./xml-tree";

const bytes = (name: string) => readFileSync(new URL(`./__fixtures__/${name}`, import.meta.url));
const draftOf = (input: Uint8Array) => mapEInvoice(readEInvoiceXml(input));
const read = (name: string) => draftOf(bytes(name));
const edited = (name: string, from: string | RegExp, to: string) =>
  Buffer.from(bytes(name).toString("utf8").replace(from, to));

describe("bytes to draft", () => {
  it("reads a UBL 2.1 Invoice", () => {
    expect(read("ubl-invoice.xml")).toEqual({
      format: "UBL",
      kind: "INVOICE",
      number: "FX-2026-001",
      issueDate: "2026-11-02",
      dueDate: "2026-11-30",
      currency: "EUR",
      supplierName: "Lantern Works Ltd",
      supplierTaxId: "XX000000001",
      buyerName: "Quill Harbour Ltd",
      orderReference: "11111111-2222-4333-8444-555555555555",
      creditedInvoiceNumber: null,
      statedNetMinor: 24000,
      statedTaxMinor: 4560,
      statedGrossMinor: 28560,
      allowanceTotalMinor: 0,
      chargeTotalMinor: 0,
      lines: [
        { description: "Desk lamp", quantity: 4, unitPriceMinor: 1250, netMinor: 5000, taxRateBps: 1900, taxCategory: "S" },
        {
          description: "Fitting hours - On site (qty 2.5 HUR at 76.00)",
          name: "Fitting hours",
          quantity: 1,
          unitPriceMinor: 19000,
          netMinor: 19000,
          taxRateBps: 1900,
          taxCategory: "S",
        },
      ],
      warnings: [{ code: "LINE_COLLAPSED", line: 2 }],
    });
  });

  it("a document without an order reference has orderReference null", () => {
    expect(read("ubl-invoice-no-order.xml").orderReference).toBeNull();
  });

  it("reads a UBL 2.1 CreditNote with its billing reference", () => {
    const draft = read("ubl-credit-note.xml");
    expect([draft.format, draft.kind, draft.number]).toEqual(["UBL", "CREDIT_NOTE", "FX-CN-007"]);
    expect(draft.creditedInvoiceNumber).toBe("FX-2026-001");
    expect(draft.lines).toEqual([
      { description: "Desk lamp", quantity: 1, unitPriceMinor: 1250, netMinor: 1250, taxRateBps: null, taxCategory: "AE" },
    ]);
    expect(draft.warnings).toContainEqual({ code: "TAX_CATEGORY_NOT_STANDARD", line: 1, value: "AE" });
  });

  it("reads a CII CrossIndustryInvoice", () => {
    expect(read("cii-invoice.xml")).toEqual({
      format: "CII",
      kind: "INVOICE",
      number: "CII-2026-010",
      issueDate: "2026-11-03",
      dueDate: "2026-12-03",
      currency: "EUR",
      supplierName: "Meridian Parts s.r.o.",
      supplierTaxId: "XX000000002",
      buyerName: "Quill Harbour Ltd",
      orderReference: "PO-77",
      creditedInvoiceNumber: null,
      statedNetMinor: 2400,
      statedTaxMinor: 180,
      statedGrossMinor: 2580,
      allowanceTotalMinor: 0,
      chargeTotalMinor: 0,
      lines: [{ description: "Copper wire \u2013 10 m", quantity: 3, unitPriceMinor: 800, netMinor: 2400, taxRateBps: 750, taxCategory: "S" }],
      warnings: [],
    });
  });

  it("reads a CII document with type code 381 as a credit note", () => {
    const draft = read("cii-credit-note.xml");
    expect([draft.kind, draft.creditedInvoiceNumber]).toEqual(["CREDIT_NOTE", "CII-2026-010"]);
  });

  it("decodes numeric character references", () => {
    const draft = draftOf(edited("ubl-invoice.xml", "Lantern Works Ltd", "Caf&#233; &#x10C;ern&#253; &amp;amp; Co"));
    expect(draft.supplierName).toBe("Caf\u00e9 \u010cern\u00fd &amp; Co");
  });

  it("a document of 500 lines with an entity in every description parses", () => {
    const xml = bytes("ubl-invoice.xml").toString("utf8");
    const one = /<cac:InvoiceLine>[\s\S]*?<\/cac:InvoiceLine>/.exec(xml)![0].replace("Desk lamp", "Nuts &amp; bolts");
    const many = xml.replace(/<cac:InvoiceLine>[\s\S]*<\/cac:InvoiceLine>/, one.repeat(500));
    const draft = draftOf(Buffer.from(many));
    expect(draft.lines).toHaveLength(500);
    expect(draft.lines[499].description).toBe("Nuts & bolts");
  });
});
