import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { bindEn16931 } from "@/domain/en16931/bind";
import { evaluateRules, validateEn16931 } from "@/domain/en16931/evaluate";
import { countWork } from "@/domain/en16931/work.test-support";
import { EN16931_RULES } from "@/domain/en16931/rules";
import type { EInvoiceDocument } from "@/domain/en16931/model";
import { EInvoiceRefusal } from "@/domain/einvoice";
import { loadOfficialCases, loadOfficialDocuments } from "./en16931-official.test-support";
import { readEInvoiceXml } from "./xml-tree";

const official = (folder: string, file: string) =>
  readFileSync(new URL(`./__fixtures__/en16931/${folder}/${file}`, import.meta.url));
const texts = (values: { text: string }[] | undefined) => values?.map((v) => v.text);

// Element paths (below the root) that the model does not hold. Each sits in at least one of the 62 official documents.
// They are details of parties, addresses, notes, references and payment text that no business rule of EN 16931 names.
const UNREAD_ALLOWLIST = [
  "cac:AccountingCustomerParty/cac:Party/cac:Contact",
  "cac:AccountingCustomerParty/cac:Party/cac:PartyTaxScheme",
  "cac:AccountingCustomerParty/cac:Party/cac:PostalAddress/cac:AddressLine",
  "cac:AccountingCustomerParty/cac:Party/cac:PostalAddress/cbc:AdditionalStreetName",
  "cac:AccountingCustomerParty/cac:Party/cac:PostalAddress/cbc:CityName",
  "cac:AccountingCustomerParty/cac:Party/cac:PostalAddress/cbc:CountrySubentity",
  "cac:AccountingCustomerParty/cac:Party/cac:PostalAddress/cbc:PostalZone",
  "cac:AccountingCustomerParty/cac:Party/cac:PostalAddress/cbc:StreetName",
  "cac:AccountingSupplierParty/cac:Party/cac:Contact",
  "cac:AccountingSupplierParty/cac:Party/cac:PartyLegalEntity/cbc:CompanyLegalForm",
  "cac:AccountingSupplierParty/cac:Party/cac:PostalAddress/cac:AddressLine",
  "cac:AccountingSupplierParty/cac:Party/cac:PostalAddress/cbc:AdditionalStreetName",
  "cac:AccountingSupplierParty/cac:Party/cac:PostalAddress/cbc:CityName",
  "cac:AccountingSupplierParty/cac:Party/cac:PostalAddress/cbc:CountrySubentity",
  "cac:AccountingSupplierParty/cac:Party/cac:PostalAddress/cbc:PostalZone",
  "cac:AccountingSupplierParty/cac:Party/cac:PostalAddress/cbc:StreetName",
  "cac:AdditionalDocumentReference/cbc:DocumentTypeCode",
  "cac:AllowanceCharge/cbc:MultiplierFactorNumeric",
  "cac:BillingReference/cac:InvoiceDocumentReference/cbc:IssueDate",
  "cac:ContractDocumentReference",
  "cac:CreditNoteLine/cac:AllowanceCharge/cbc:MultiplierFactorNumeric",
  "cac:CreditNoteLine/cac:Item/cac:BuyersItemIdentification",
  "cac:CreditNoteLine/cac:Item/cac:SellersItemIdentification",
  "cac:CreditNoteLine/cac:OrderLineReference",
  "cac:CreditNoteLine/cac:Price/cac:AllowanceCharge/cbc:ChargeIndicator",
  "cac:CreditNoteLine/cbc:AccountingCost",
  "cac:CreditNoteLine/cbc:Note",
  "cac:Delivery/cac:DeliveryLocation/cac:Address/cac:AddressLine",
  "cac:Delivery/cac:DeliveryLocation/cac:Address/cbc:AdditionalStreetName",
  "cac:Delivery/cac:DeliveryLocation/cac:Address/cbc:CityName",
  "cac:Delivery/cac:DeliveryLocation/cac:Address/cbc:CountrySubentity",
  "cac:Delivery/cac:DeliveryLocation/cac:Address/cbc:PostalZone",
  "cac:Delivery/cac:DeliveryLocation/cac:Address/cbc:StreetName",
  "cac:Delivery/cac:DeliveryParty",
  "cac:DespatchDocumentReference",
  "cac:InvoiceLine/cac:AllowanceCharge/cbc:MultiplierFactorNumeric",
  // A line document reference with no type code 130 is not BT-128 (BR-CL-07 context): ubl-tc434-example5.xml has two.
  "cac:InvoiceLine/cac:DocumentReference",
  "cac:InvoiceLine/cac:Item/cac:BuyersItemIdentification",
  "cac:InvoiceLine/cac:Item/cac:SellersItemIdentification",
  "cac:InvoiceLine/cac:OrderLineReference",
  "cac:InvoiceLine/cac:Price/cac:AllowanceCharge/cbc:ChargeIndicator",
  "cac:InvoiceLine/cbc:AccountingCost",
  "cac:InvoiceLine/cbc:Note",
  "cac:OrderReference/cbc:SalesOrderID",
  "cac:OriginatorDocumentReference",
  "cac:PaymentMeans/cac:PayeeFinancialAccount/cac:FinancialInstitutionBranch",
  "cac:PaymentMeans/cac:PayeeFinancialAccount/cbc:Name",
  "cac:PaymentMeans/cac:PaymentMandate",
  "cac:PaymentMeans/cbc:PaymentID",
  "cac:PaymentTerms",
  "cac:ProjectReference",
  "cac:ReceiptDocumentReference",
  "cac:TaxRepresentativeParty/cac:PostalAddress/cac:AddressLine",
  "cac:TaxRepresentativeParty/cac:PostalAddress/cbc:AdditionalStreetName",
  "cac:TaxRepresentativeParty/cac:PostalAddress/cbc:CityName",
  "cac:TaxRepresentativeParty/cac:PostalAddress/cbc:CountrySubentity",
  "cac:TaxRepresentativeParty/cac:PostalAddress/cbc:PostalZone",
  "cac:TaxRepresentativeParty/cac:PostalAddress/cbc:StreetName",
  "cbc:AccountingCost",
  "cbc:BuyerReference",
  "cbc:ProfileID",
  "cbc:UBLVersionID",
  "rsm:ExchangedDocument/ram:IncludedNote",
  "rsm:ExchangedDocument/ram:IncludedNote/ram:Content",
  "rsm:ExchangedDocumentContext/ram:BusinessProcessSpecifiedDocumentContextParameter",
  "rsm:SupplyChainTradeTransaction/ram:ApplicableHeaderTradeAgreement/ram:AdditionalReferencedDocument/ram:TypeCode",
  "rsm:SupplyChainTradeTransaction/ram:ApplicableHeaderTradeAgreement/ram:BuyerReference",
  "rsm:SupplyChainTradeTransaction/ram:ApplicableHeaderTradeAgreement/ram:BuyerTradeParty/ram:DefinedTradeContact",
  "rsm:SupplyChainTradeTransaction/ram:ApplicableHeaderTradeAgreement/ram:BuyerTradeParty/ram:PostalTradeAddress/ram:CityName",
  "rsm:SupplyChainTradeTransaction/ram:ApplicableHeaderTradeAgreement/ram:BuyerTradeParty/ram:PostalTradeAddress/ram:CountrySubDivisionName",
  "rsm:SupplyChainTradeTransaction/ram:ApplicableHeaderTradeAgreement/ram:BuyerTradeParty/ram:PostalTradeAddress/ram:LineOne",
  "rsm:SupplyChainTradeTransaction/ram:ApplicableHeaderTradeAgreement/ram:BuyerTradeParty/ram:PostalTradeAddress/ram:LineThree",
  "rsm:SupplyChainTradeTransaction/ram:ApplicableHeaderTradeAgreement/ram:BuyerTradeParty/ram:PostalTradeAddress/ram:LineTwo",
  "rsm:SupplyChainTradeTransaction/ram:ApplicableHeaderTradeAgreement/ram:BuyerTradeParty/ram:PostalTradeAddress/ram:PostcodeCode",
  "rsm:SupplyChainTradeTransaction/ram:ApplicableHeaderTradeAgreement/ram:ContractReferencedDocument",
  "rsm:SupplyChainTradeTransaction/ram:ApplicableHeaderTradeAgreement/ram:SellerOrderReferencedDocument",
  "rsm:SupplyChainTradeTransaction/ram:ApplicableHeaderTradeAgreement/ram:SellerTaxRepresentativeTradeParty/ram:PostalTradeAddress/ram:CityName",
  "rsm:SupplyChainTradeTransaction/ram:ApplicableHeaderTradeAgreement/ram:SellerTaxRepresentativeTradeParty/ram:PostalTradeAddress/ram:CountrySubDivisionName",
  "rsm:SupplyChainTradeTransaction/ram:ApplicableHeaderTradeAgreement/ram:SellerTaxRepresentativeTradeParty/ram:PostalTradeAddress/ram:LineOne",
  "rsm:SupplyChainTradeTransaction/ram:ApplicableHeaderTradeAgreement/ram:SellerTaxRepresentativeTradeParty/ram:PostalTradeAddress/ram:LineTwo",
  "rsm:SupplyChainTradeTransaction/ram:ApplicableHeaderTradeAgreement/ram:SellerTaxRepresentativeTradeParty/ram:PostalTradeAddress/ram:PostcodeCode",
  "rsm:SupplyChainTradeTransaction/ram:ApplicableHeaderTradeAgreement/ram:SellerTradeParty/ram:DefinedTradeContact",
  "rsm:SupplyChainTradeTransaction/ram:ApplicableHeaderTradeAgreement/ram:SellerTradeParty/ram:Description",
  "rsm:SupplyChainTradeTransaction/ram:ApplicableHeaderTradeAgreement/ram:SellerTradeParty/ram:PostalTradeAddress/ram:CityName",
  "rsm:SupplyChainTradeTransaction/ram:ApplicableHeaderTradeAgreement/ram:SellerTradeParty/ram:PostalTradeAddress/ram:CountrySubDivisionName",
  "rsm:SupplyChainTradeTransaction/ram:ApplicableHeaderTradeAgreement/ram:SellerTradeParty/ram:PostalTradeAddress/ram:LineOne",
  "rsm:SupplyChainTradeTransaction/ram:ApplicableHeaderTradeAgreement/ram:SellerTradeParty/ram:PostalTradeAddress/ram:LineThree",
  "rsm:SupplyChainTradeTransaction/ram:ApplicableHeaderTradeAgreement/ram:SellerTradeParty/ram:PostalTradeAddress/ram:LineTwo",
  "rsm:SupplyChainTradeTransaction/ram:ApplicableHeaderTradeAgreement/ram:SellerTradeParty/ram:PostalTradeAddress/ram:PostcodeCode",
  "rsm:SupplyChainTradeTransaction/ram:ApplicableHeaderTradeAgreement/ram:SpecifiedProcuringProject",
  "rsm:SupplyChainTradeTransaction/ram:ApplicableHeaderTradeDelivery/ram:DespatchAdviceReferencedDocument",
  "rsm:SupplyChainTradeTransaction/ram:ApplicableHeaderTradeDelivery/ram:ReceivingAdviceReferencedDocument",
  "rsm:SupplyChainTradeTransaction/ram:ApplicableHeaderTradeDelivery/ram:ShipToTradeParty/ram:Name",
  "rsm:SupplyChainTradeTransaction/ram:ApplicableHeaderTradeDelivery/ram:ShipToTradeParty/ram:PostalTradeAddress/ram:CityName",
  "rsm:SupplyChainTradeTransaction/ram:ApplicableHeaderTradeDelivery/ram:ShipToTradeParty/ram:PostalTradeAddress/ram:CountrySubDivisionName",
  "rsm:SupplyChainTradeTransaction/ram:ApplicableHeaderTradeDelivery/ram:ShipToTradeParty/ram:PostalTradeAddress/ram:LineOne",
  "rsm:SupplyChainTradeTransaction/ram:ApplicableHeaderTradeDelivery/ram:ShipToTradeParty/ram:PostalTradeAddress/ram:LineTwo",
  "rsm:SupplyChainTradeTransaction/ram:ApplicableHeaderTradeDelivery/ram:ShipToTradeParty/ram:PostalTradeAddress/ram:PostcodeCode",
  "rsm:SupplyChainTradeTransaction/ram:ApplicableHeaderTradeSettlement/ram:CreditorReferenceID",
  "rsm:SupplyChainTradeTransaction/ram:ApplicableHeaderTradeSettlement/ram:InvoiceReferencedDocument/ram:FormattedIssueDateTime",
  "rsm:SupplyChainTradeTransaction/ram:ApplicableHeaderTradeSettlement/ram:PaymentReference",
  "rsm:SupplyChainTradeTransaction/ram:ApplicableHeaderTradeSettlement/ram:ReceivableSpecifiedTradeAccountingAccount",
  "rsm:SupplyChainTradeTransaction/ram:ApplicableHeaderTradeSettlement/ram:SpecifiedTradeAllowanceCharge/ram:CalculationPercent",
  "rsm:SupplyChainTradeTransaction/ram:ApplicableHeaderTradeSettlement/ram:SpecifiedTradePaymentTerms",
  "rsm:SupplyChainTradeTransaction/ram:ApplicableHeaderTradeSettlement/ram:SpecifiedTradePaymentTerms/ram:Description",
  "rsm:SupplyChainTradeTransaction/ram:ApplicableHeaderTradeSettlement/ram:SpecifiedTradePaymentTerms/ram:DirectDebitMandateID",
  "rsm:SupplyChainTradeTransaction/ram:ApplicableHeaderTradeSettlement/ram:SpecifiedTradeSettlementPaymentMeans/ram:Information",
  "rsm:SupplyChainTradeTransaction/ram:ApplicableHeaderTradeSettlement/ram:SpecifiedTradeSettlementPaymentMeans/ram:PayeePartyCreditorFinancialAccount/ram:AccountName",
  "rsm:SupplyChainTradeTransaction/ram:ApplicableHeaderTradeSettlement/ram:SpecifiedTradeSettlementPaymentMeans/ram:PayeeSpecifiedCreditorFinancialInstitution",
  "rsm:SupplyChainTradeTransaction/ram:IncludedSupplyChainTradeLineItem/ram:AssociatedDocumentLineDocument/ram:IncludedNote",
  "rsm:SupplyChainTradeTransaction/ram:IncludedSupplyChainTradeLineItem/ram:SpecifiedLineTradeAgreement/ram:BuyerOrderReferencedDocument",
  "rsm:SupplyChainTradeTransaction/ram:IncludedSupplyChainTradeLineItem/ram:SpecifiedLineTradeAgreement/ram:GrossPriceProductTradePrice/ram:AppliedTradeAllowanceCharge/ram:ChargeIndicator",
  "rsm:SupplyChainTradeTransaction/ram:IncludedSupplyChainTradeLineItem/ram:SpecifiedLineTradeSettlement/ram:ReceivableSpecifiedTradeAccountingAccount",
  "rsm:SupplyChainTradeTransaction/ram:IncludedSupplyChainTradeLineItem/ram:SpecifiedLineTradeSettlement/ram:SpecifiedTradeAllowanceCharge/ram:CalculationPercent",
  "rsm:SupplyChainTradeTransaction/ram:IncludedSupplyChainTradeLineItem/ram:SpecifiedTradeProduct/ram:BuyerAssignedID",
  "rsm:SupplyChainTradeTransaction/ram:IncludedSupplyChainTradeLineItem/ram:SpecifiedTradeProduct/ram:SellerAssignedID",
];

describe("official documents through the reader", () => {
  it("reads all 62 whole documents", () => {
    const documents = loadOfficialDocuments();
    expect(documents).toHaveLength(62);
    for (const d of documents) {
      const result = readEInvoiceXml(d.xml);
      expect(result.format, d.file).toBe(d.syntax);
    }
  });

  it("reads each of the 1,140 inner documents of the unit test sets with no refusal", () => {
    const seen = new Set<string>();
    let refused = 0;
    for (const c of loadOfficialCases()) {
      const key = `${c.set}/${c.file}/${c.index}`;
      if (seen.has(key)) continue;
      seen.add(key);
      try {
        readEInvoiceXml(c.xml);
      } catch (error) {
        if (!(error instanceof EInvoiceRefusal)) throw error;
        refused++;
      }
    }
    expect(seen.size).toBe(1140);
    expect(refused).toBe(0);
  });
});

describe("binder on the two official examples", () => {
  it("gives the number, currency, lines, VAT breakdown groups and totals the UBL file states", () => {
    const { doc } = bindEn16931(readEInvoiceXml(official("examples-ubl", "ubl-tc434-example1.xml")));
    expect(texts(doc.bt["BT-1"])).toEqual(["12115118"]);
    expect(texts(doc.bt["BT-5"])).toEqual(["EUR"]);
    expect(texts(doc.bt["BT-3"])).toEqual(["380"]);
    expect(doc.bg["BG-25"]).toHaveLength(20);
    expect(doc.bg["BG-23"]).toHaveLength(2);
    expect(texts(doc.bt["BT-106"])).toEqual(["229.60"]);
    expect(texts(doc.bt["BT-109"])).toEqual(["229.60"]);
    expect(texts(doc.bt["BT-112"])).toEqual(["250.33"]);
    expect(texts(doc.bt["BT-110"])).toEqual(["20.73"]);
    expect(doc.bg["BG-25"]?.[0].bt["BT-131"]).toEqual([{ text: "19.90", attrs: { currencyID: "EUR" } }]);
  });

  it("gives the same facts for the CII file", () => {
    const { doc } = bindEn16931(readEInvoiceXml(official("examples-cii", "CII_example1.xml")));
    expect(texts(doc.bt["BT-1"])).toEqual(["12115118"]);
    expect(texts(doc.bt["BT-5"])).toEqual(["EUR"]);
    expect(texts(doc.bt["BT-3"])).toEqual(["380"]);
    expect(doc.bg["BG-25"]).toHaveLength(20);
    expect(doc.bg["BG-23"]).toHaveLength(2);
    expect(texts(doc.bt["BT-106"])).toEqual(["229.6"]);
    expect(texts(doc.bt["BT-109"])).toEqual(["229.6"]);
    expect(texts(doc.bt["BT-112"])).toEqual(["250.33"]);
    expect(texts(doc.bt["BT-110"])).toEqual(["20.73"]);
    expect(doc.bg["BG-25"]?.[0].bt["BT-131"]).toEqual([{ text: "19.9", attrs: {} }]);
  });
});

describe("binding coverage over the 62 official documents", () => {
  const hits = new Map<string, number>();

  it("leaves no element unread outside the allowlist", () => {
    const outside = new Set<string>();
    for (const d of loadOfficialDocuments()) {
      const document = readEInvoiceXml(d.xml);
      expect(document.foreign.count, d.file).toBe(0);
      const { unread } = bindEn16931(document, 100_000);
      for (const sample of unread.samples) {
        const path = sample.split("/").slice(1).join("/");
        hits.set(path, (hits.get(path) ?? 0) + 1);
        if (!UNREAD_ALLOWLIST.includes(path)) outside.add(`${d.file}: ${path}`);
      }
    }
    expect([...outside]).toEqual([]);
    console.log(`binding coverage: unread outside the allowlist 0; allowlist of ${UNREAD_ALLOWLIST.length} element paths:\n${UNREAD_ALLOWLIST.join("\n")}`);
  });

  it("holds no allowlist entry that no document needs", () => {
    expect(UNREAD_ALLOWLIST.filter((path) => !hits.has(path))).toEqual([]);
  });
});

describe("engine over the 1,140 official inner documents", () => {
  it("reads, binds and evaluates each one, and nothing throws", () => {
    const seen = new Set<string>();
    let done = 0;
    for (const c of loadOfficialCases()) {
      const key = `${c.set}/${c.file}/${c.index}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const document: EInvoiceDocument = readEInvoiceXml(c.xml);
      const { doc } = bindEn16931(document);
      expect(doc.bt).toBeDefined();
      // Whatever is registered runs without a throw; with no rule given the result is empty.
      const result = validateEn16931(document);
      expect(result.rulesRun).toBe(EN16931_RULES.length);
      expect(result.syntax).toBe(c.set === "cii" ? "CII" : "UBL");
      const none = evaluateRules(document, []);
      expect([none.artefact, none.rulesRun, none.failed]).toEqual(["1.3.17", 0, []]);
      done++;
    }
    console.log(`EN 16931 official engine: ${done} of ${seen.size} cases read and bound`);
    expect(done).toBe(1140);
  });
});

describe("binder cost on large repeated elements (S1 HIGH 1)", () => {
  const UBL_ROOT = (inner: string) =>
    '<Invoice xmlns="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2" ' +
    'xmlns:cac="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2" ' +
    'xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2">' +
    `<cbc:ID>1</cbc:ID><cbc:DocumentCurrencyCode>EUR</cbc:DocumentCurrencyCode>${inner}</Invoice>`;
  // Work is counted on the node tree: a binder that walks the siblings or the seen elements again for each one of them
  // does millions of reads or writes on these files.
  const bound = (label: string, xml: string) => {
    const document = readEInvoiceXml(new TextEncoder().encode(xml));
    const { result, reads, writes, steps } = countWork(document.node, ["name", "text"], () => bindEn16931(document));
    validateEn16931(document);
    console.log(`binder work, ${label}: ${xml.length} bytes, ${reads} node reads, ${writes} map and set writes, ${steps} array steps`);
    expect(reads + writes + steps, label).toBeLessThan(2_000_000);
    return result.doc;
  };

  it("binds 8,000 VAT scheme ids beside 8,000 seller VAT identifiers (BT-31) in linear cost", () => {
    const ids = "<cbc:ID>VAT</cbc:ID>".repeat(8000);
    const companies = "<cbc:CompanyID>NL1</cbc:CompanyID>".repeat(8000);
    const xml = UBL_ROOT(
      `<cac:AccountingSupplierParty><cac:Party><cac:PartyTaxScheme>${companies}<cac:TaxScheme>${ids}</cac:TaxScheme></cac:PartyTaxScheme></cac:Party></cac:AccountingSupplierParty>`,
    );
    expect(xml.length).toBeGreaterThan(400_000);
    const doc = bound("8,000 BT-31", xml);
    expect(doc.bg["BG-4"]?.[0].bt["BT-31"]).toHaveLength(8000);
  }, 60_000);

  it("binds 12,000 VAT totals in one TaxTotal (BT-110) in linear cost", () => {
    const amounts = '<cbc:TaxAmount currencyID="EUR">1.00</cbc:TaxAmount>'.repeat(12_000);
    const doc = bound("12,000 BT-110", UBL_ROOT(`<cac:TaxTotal>${amounts}</cac:TaxTotal>`));
    expect(doc.bt["BT-110"]).toHaveLength(12_000);
  }, 60_000);
});

// R1 HIGH-1: an official error case that binds equal to a success case of the same rule cannot be told apart by any
// rule. The ids are the 223 business rules of the 1.3.17 artefacts: every BR- id of the test files except BR-CO-25,
// which has a test file but no assert in 1.3.17.
const EQUAL_BINDING_EXCEPTIONS = [
  // The credit note cases put cac:InvoiceLine under a CreditNote root; the credit note table reads cac:CreditNoteLine
  // only (coordinator ruling, fix round 1), so both bind to the same model.
  "ubl-creditnote/BR-CL-18.xml#0 success",
  "ubl-creditnote/BR-CL-18.xml#1 error",
];

describe("official error cases bind apart from the success cases of the same rule", () => {
  it("leaves only the listed exceptions", () => {
    type Cases = { ok: Map<string, string[]>; err: { json: string; name: string }[] };
    const by = new Map<string, Cases>();
    for (const c of loadOfficialCases()) {
      if (!c.ruleId.startsWith("BR-") || c.ruleId === "BR-CO-25") continue;
      const document = readEInvoiceXml(c.xml);
      const key = `${c.set === "cii" ? "CII" : "UBL"} ${c.ruleId}`;
      const json = document.root + JSON.stringify(bindEn16931(document).doc);
      const name = `${c.set}/${c.file}#${c.index} ${c.expect}`;
      const entry: Cases = by.get(key) ?? { ok: new Map(), err: [] };
      if (c.expect === "success") entry.ok.set(json, [...(entry.ok.get(json) ?? []), name]);
      else entry.err.push({ json, name }); // error and warning expectations alike, as in the R1 probe
      by.set(key, entry);
    }
    const equal = new Set<string>();
    let compared = 0;
    for (const entry of by.values()) {
      if (entry.err.length === 0 || entry.ok.size === 0) continue;
      compared++;
      for (const e of entry.err) {
        const twins = entry.ok.get(e.json);
        if (!twins) continue;
        equal.add(e.name);
        for (const twin of twins) equal.add(twin);
      }
    }
    expect(compared).toBe(193);
    expect([...equal].sort()).toEqual([...EQUAL_BINDING_EXCEPTIONS].sort());
  });
});
