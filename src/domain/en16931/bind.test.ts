import { describe, expect, it } from "vitest";
import { bindEn16931 } from "./bind";
import type { EInvoiceDocument, XmlNode } from "./model";

const el = (name: string, text = "", children: XmlNode[] = [], attrs: Record<string, string> = {}): XmlNode => ({ name, attrs, text, children });
const ubl = (children: XmlNode[], root: "Invoice" | "CreditNote" = "Invoice"): EInvoiceDocument => ({
  format: "UBL",
  root,
  tree: {},
  node: el(root === "Invoice" ? "ubl:Invoice" : "cn:CreditNote", "", children),
  foreign: { count: 0, samples: [] },
});
const cii = (children: XmlNode[]): EInvoiceDocument => ({
  format: "CII",
  root: "CrossIndustryInvoice",
  tree: {},
  node: el("rsm:CrossIndustryInvoice", "", children),
  foreign: { count: 0, samples: [] },
});
const texts = (values: { text: string }[] | undefined) => values?.map((v) => v.text);

describe("bindEn16931, UBL", () => {
  const line = (id: string, amount: string, extra: XmlNode[] = []) =>
    el("cac:InvoiceLine", "", [
      el("cbc:ID", id),
      el("cbc:InvoicedQuantity", "2", [], { unitCode: "C62" }),
      el("cbc:LineExtensionAmount", amount, [], { currencyID: "EUR" }),
      ...extra,
    ]);
  const doc = ubl([
    el("cbc:ID", "INV-1"),
    el("cbc:DocumentCurrencyCode", "EUR"),
    el("cbc:TaxCurrencyCode", "CZK"),
    el("cac:AllowanceCharge", "", [el("cbc:ChargeIndicator", "false"), el("cbc:Amount", "5.00")]),
    el("cac:AllowanceCharge", "", [el("cbc:ChargeIndicator", "true"), el("cbc:Amount", "7.00")]),
    el("cac:AllowanceCharge", "", [el("cbc:ChargeIndicator", "0"), el("cbc:Amount", "1.00")]),
    el("cac:TaxTotal", "", [
      el("cbc:TaxAmount", "19.00", [], { currencyID: "EUR" }),
      el("cac:TaxSubtotal", "", [
        el("cbc:TaxableAmount", "100.00"),
        el("cac:TaxCategory", "", [el("cbc:ID", "S"), el("cbc:Percent", "19"), el("cac:TaxScheme", "", [el("cbc:ID", "Vat")])]),
      ]),
      el("cac:TaxSubtotal", "", [
        el("cbc:TaxableAmount", "9.00"),
        el("cac:TaxCategory", "", [el("cbc:ID", "Z"), el("cac:TaxScheme", "", [el("cbc:ID", "GST")])]),
      ]),
    ]),
    el("cac:TaxTotal", "", [el("cbc:TaxAmount", "475.00", [], { currencyID: "CZK" })]),
    el("cac:AccountingSupplierParty", "", [
      el("cac:Party", "", [
        el("cac:PartyTaxScheme", "", [el("cbc:CompanyID", "XX123"), el("cac:TaxScheme", "", [el("cbc:ID", "vat")])]),
        el("cac:PartyTaxScheme", "", [el("cbc:CompanyID", "TAX-7"), el("cac:TaxScheme", "", [el("cbc:ID", "LOC")])]),
        el("cac:PostalAddress", "", [el("cac:Country", "", [el("cbc:IdentificationCode", "DE")])]),
      ]),
    ]),
    line("1", "50.00", [el("cac:AllowanceCharge", "", [el("cbc:ChargeIndicator", "false"), el("cbc:Amount", "2.00")])]),
    line("2", "50.00"),
    el("cac:AdditionalDocumentReference", "", [el("cbc:ID", "OBJ-1"), el("cbc:DocumentTypeCode", "130")]),
    el("cac:AdditionalDocumentReference", "", [el("cbc:ID", "DOC-1")]),
    el("cbc:Weird", "x"),
    el("cac:LegalMonetaryTotal", "", [el("cbc:PayableAmount", "119.00"), el("cbc:Odd", "y")]),
  ]);
  const { doc: root, unread } = bindEn16931(doc);

  it("reads a field into its key, with the attributes", () => {
    expect(root.bt["BT-1"]).toEqual([{ text: "INV-1", attrs: {} }]);
    expect(texts(root.bt["BT-5"])).toEqual(["EUR"]);
    expect(root.bt["BT-2"]).toBeUndefined();
  });

  it("tells allowances from charges by the indicator, with false and 0 both an allowance", () => {
    expect(root.bg["BG-20"]?.map((g) => texts(g.bt["BT-92"]))).toEqual([["5.00"], ["1.00"]]);
    expect(root.bg["BG-21"]?.map((g) => texts(g.bt["BT-99"]))).toEqual([["7.00"]]);
  });

  it("picks the VAT total in the document currency and the one in the accounting currency", () => {
    expect(texts(root.bt["BT-110"])).toEqual(["19.00"]);
    expect(texts(root.bt["BT-111"])).toEqual(["475.00"]);
    expect(texts(root.bt["BT-115"])).toEqual(["119.00"]);
  });

  it("reads the VAT breakdown groups, and a category only of the VAT scheme, whatever the case of the scheme id", () => {
    expect(root.bg["BG-23"]).toHaveLength(2);
    expect(texts(root.bg["BG-23"]?.[0].bt["BT-118"])).toEqual(["S"]);
    expect(texts(root.bg["BG-23"]?.[0].bt["BT-119"])).toEqual(["19"]);
    expect(texts(root.bg["BG-23"]?.[1].bt["BT-116"])).toEqual(["9.00"]);
    expect(root.bg["BG-23"]?.[1].bt["BT-118"]).toBeUndefined();
  });

  it("splits the VAT identifier (scheme id compared upper-cased) from another tax identifier of the seller", () => {
    const seller = root.bg["BG-4"]?.[0];
    expect(texts(seller?.bt["BT-31"])).toEqual(["XX123"]);
    expect(texts(seller?.bt["BT-32"])).toEqual(["TAX-7"]);
    expect(texts(seller?.bg["BG-5"]?.[0].bt["BT-40"])).toEqual(["DE"]);
  });

  it("numbers the lines from 1 and gives a nested group the line of its parent", () => {
    const lines = root.bg["BG-25"] ?? [];
    expect(lines.map((g) => g.line)).toEqual([1, 2]);
    expect(texts(lines[0].bt["BT-126"])).toEqual(["1"]);
    expect(lines[0].bt["BT-130"]).toEqual([{ text: "C62", attrs: {} }]);
    expect(texts(lines[0].bt["BT-129"])).toEqual(["2"]);
    expect(lines[0].bg["BG-27"]?.[0].line).toBe(1);
    expect(root.bg["BG-20"]?.[0].line).toBeUndefined();
  });

  it("reads the object identifier (type 130) as BT-18 and every additional document reference as BG-24, as the Schematron context does", () => {
    expect(texts(root.bt["BT-18"])).toEqual(["OBJ-1"]);
    expect(root.bg["BG-24"]).toHaveLength(2);
    expect(root.bg["BG-24"]?.map((g) => texts(g.bt["BT-122"]))).toEqual([["OBJ-1"], ["DOC-1"]]);
  });

  it("counts the elements no row reads, with sample paths", () => {
    expect(unread.count).toBe(3);
    expect(unread.samples).toEqual([
      "ubl:Invoice/cac:TaxTotal/cac:TaxSubtotal/cac:TaxCategory",
      "ubl:Invoice/cbc:Weird",
      "ubl:Invoice/cac:LegalMonetaryTotal/cbc:Odd",
    ]);
  });

  it("does not count what a row reads on its way", () => {
    const { unread: none } = bindEn16931(ubl([el("cbc:ID", "1"), el("cac:AccountingSupplierParty", "", [el("cac:Party", "", [el("cac:PostalAddress", "", [el("cac:Country", "", [el("cbc:IdentificationCode", "DE")])])])])]));
    expect(none).toEqual({ count: 0, samples: [] });
  });

  it("shows a name that is not a plain name as ?, and keeps at most 10 samples", () => {
    const odd = ubl([el("cbc:a$b", "1"), el("cbc:" + "x".repeat(90), "1"), ...Array.from({ length: 14 }, (_, i) => el(`cbc:Extra${i}`, "1"))]);
    const { unread: result } = bindEn16931(odd);
    expect(result.count).toBe(16);
    expect(result.samples).toHaveLength(10);
    expect(result.samples.slice(0, 2)).toEqual(["?", "?"]);
    for (const sample of result.samples) expect(sample === "?" || /^[A-Za-z][A-Za-z0-9:._/-]*$/.test(sample)).toBe(true);
  });

  it("does not count an unread element's own children again", () => {
    const { unread: result } = bindEn16931(ubl([el("cac:Unknown", "", [el("cbc:A", "1"), el("cbc:B", "2")])]));
    expect(result.count).toBe(1);
  });

  it("reads a name like __proto__ without a prototype change", () => {
    const { doc: result, unread: u } = bindEn16931(ubl([el("cbc:__proto__", "1"), el("cbc:ID", "7")]));
    expect(u.count).toBe(1);
    expect(texts(result.bt["BT-1"])).toEqual(["7"]);
    expect(Object.getPrototypeOf(result.bt)).toBe(Object.prototype);
  });

  it("reads a credit note by its own line and type code names", () => {
    const { doc: note } = bindEn16931(
      ubl(
        [
          el("cbc:CreditNoteTypeCode", "381"),
          el("cac:CreditNoteLine", "", [el("cbc:ID", "1"), el("cbc:CreditedQuantity", "3", [], { unitCode: "KGM" })]),
          el("cac:InvoiceLine", "", [el("cbc:ID", "9")]),
        ],
        "CreditNote",
      ),
    );
    expect(texts(note.bt["BT-3"])).toEqual(["381"]);
    expect(note.bg["BG-25"]).toHaveLength(1);
    expect(texts(note.bg["BG-25"]?.[0].bt["BT-129"])).toEqual(["3"]);
  });
});

describe("bindEn16931, CII", () => {
  const trade = (name: string, children: XmlNode[]) => el(`ram:${name}`, "", children);
  const doc = cii([
    el("rsm:ExchangedDocument", "", [el("ram:ID", "C-1"), el("ram:IssueDateTime", "", [el("udt:DateTimeString", "20261120", [], { format: "102" })])]),
    el("rsm:SupplyChainTradeTransaction", "", [
      trade("ApplicableHeaderTradeAgreement", [
        trade("SellerTradeParty", [
          el("ram:Name", "Seller"),
          trade("SpecifiedTaxRegistration", [el("ram:ID", "DE1", [], { schemeID: "VA" })]),
          trade("SpecifiedTaxRegistration", [el("ram:ID", "FC1", [], { schemeID: "FC" })]),
          el("ram:ID", "S-ID"),
          el("ram:GlobalID", "S-GID", [], { schemeID: "0088" }),
        ]),
      ]),
      trade("ApplicableHeaderTradeSettlement", [
        el("ram:InvoiceCurrencyCode", "EUR"),
        trade("SpecifiedTradeAllowanceCharge", [trade("ChargeIndicator", [el("udt:Indicator", "false")]), el("ram:ActualAmount", "3.00")]),
        trade("SpecifiedTradeAllowanceCharge", [trade("ChargeIndicator", [el("udt:Indicator", "true")]), el("ram:ActualAmount", "4.00")]),
        trade("SpecifiedTradeSettlementHeaderMonetarySummation", [el("ram:TaxTotalAmount", "19.00", [], { currencyID: "EUR" }), el("ram:GrandTotalAmount", "119.00")]),
        trade("ApplicableTradeTax", [el("ram:CalculatedAmount", "19.00"), el("ram:TypeCode", "vat"), el("ram:CategoryCode", "S")]),
        trade("ApplicableTradeTax", [el("ram:CalculatedAmount", "1.00"), el("ram:TypeCode", "OTH"), el("ram:CategoryCode", "Z")]),
      ]),
      trade("IncludedSupplyChainTradeLineItem", [
        trade("AssociatedDocumentLineDocument", [el("ram:LineID", "1")]),
        trade("SpecifiedLineTradeDelivery", [el("ram:BilledQuantity", "4", [], { unitCode: "H87" })]),
      ]),
      trade("IncludedSupplyChainTradeLineItem", [trade("AssociatedDocumentLineDocument", [el("ram:LineID", "2")])]),
    ]),
  ]);
  const { doc: root, unread } = bindEn16931(doc);

  it("reads fields of the exchanged document with their attributes", () => {
    expect(texts(root.bt["BT-1"])).toEqual(["C-1"]);
    expect(root.bt["BT-2"]).toEqual([{ text: "20261120", attrs: { format: "102" } }]);
    expect(texts(root.bt["BT-5"])).toEqual(["EUR"]);
  });

  it("splits the VAT identifier from another registration by the scheme and reads both id elements", () => {
    const seller = root.bg["BG-4"]?.[0];
    expect(texts(seller?.bt["BT-31"])).toEqual(["DE1"]);
    expect(texts(seller?.bt["BT-32"])).toEqual(["FC1"]);
    expect(texts(seller?.bt["BT-29"])).toEqual(["S-ID", "S-GID"]);
    expect(texts(seller?.bt["BT-27"])).toEqual(["Seller"]);
  });

  it("tells allowances from charges", () => {
    expect(root.bg["BG-20"]?.map((g) => texts(g.bt["BT-92"]))).toEqual([["3.00"]]);
    expect(root.bg["BG-21"]?.map((g) => texts(g.bt["BT-99"]))).toEqual([["4.00"]]);
  });

  it("reads the totals and the VAT breakdown", () => {
    expect(texts(root.bt["BT-110"])).toEqual(["19.00"]);
    expect(texts(root.bt["BT-112"])).toEqual(["119.00"]);
    expect(texts(root.bg["BG-23"]?.[0].bt["BT-118"])).toEqual(["S"]);
  });

  it("reads the lines with their number and the unit attribute", () => {
    const lines = root.bg["BG-25"] ?? [];
    expect(lines.map((g) => g.line)).toEqual([1, 2]);
    expect(lines[0].bt["BT-130"]).toEqual([{ text: "H87", attrs: {} }]);
  });

  it("reads a breakdown of the VAT type code, compared upper-cased, and counts one of another type as unread", () => {
    expect(root.bg["BG-23"]).toHaveLength(1);
    expect(unread.count).toBe(1);
    expect(unread.samples).toEqual([
      "rsm:CrossIndustryInvoice/rsm:SupplyChainTradeTransaction/ram:ApplicableHeaderTradeSettlement/ram:ApplicableTradeTax",
    ]);
  });
});
