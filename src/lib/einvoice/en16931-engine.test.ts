import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { bindEn16931 } from "@/domain/en16931/bind";
import { evaluateRules, validateEn16931 } from "@/domain/en16931/evaluate";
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
  "cac:AllowanceCharge/cac:TaxCategory/cac:TaxScheme",
  "cac:AllowanceCharge/cbc:MultiplierFactorNumeric",
  "cac:BillingReference/cac:InvoiceDocumentReference/cbc:IssueDate",
  "cac:ContractDocumentReference",
  "cac:CreditNoteLine/cac:AllowanceCharge/cbc:MultiplierFactorNumeric",
  "cac:CreditNoteLine/cac:DocumentReference",
  "cac:CreditNoteLine/cac:Item/cac:BuyersItemIdentification",
  "cac:CreditNoteLine/cac:Item/cac:ClassifiedTaxCategory/cac:TaxScheme",
  "cac:CreditNoteLine/cac:Item/cac:SellersItemIdentification",
  "cac:CreditNoteLine/cac:OrderLineReference",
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
  "cac:InvoiceLine/cac:DocumentReference",
  "cac:InvoiceLine/cac:Item/cac:BuyersItemIdentification",
  "cac:InvoiceLine/cac:Item/cac:ClassifiedTaxCategory/cac:TaxScheme",
  "cac:InvoiceLine/cac:Item/cac:SellersItemIdentification",
  "cac:InvoiceLine/cac:OrderLineReference",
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
  "cac:TaxTotal/cac:TaxSubtotal/cac:TaxCategory/cac:TaxScheme",
  "cbc:AccountingCost",
  "cbc:BuyerReference",
  "cbc:ProfileID",
  "cbc:UBLVersionID",
  "rsm:ExchangedDocument/ram:IncludedNote/ram:Content",
  "rsm:ExchangedDocumentContext/ram:BusinessProcessSpecifiedDocumentContextParameter",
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
  "rsm:SupplyChainTradeTransaction/ram:ApplicableHeaderTradeSettlement/ram:ApplicableTradeTax/ram:TypeCode",
  "rsm:SupplyChainTradeTransaction/ram:ApplicableHeaderTradeSettlement/ram:CreditorReferenceID",
  "rsm:SupplyChainTradeTransaction/ram:ApplicableHeaderTradeSettlement/ram:InvoiceReferencedDocument/ram:FormattedIssueDateTime",
  "rsm:SupplyChainTradeTransaction/ram:ApplicableHeaderTradeSettlement/ram:PaymentReference",
  "rsm:SupplyChainTradeTransaction/ram:ApplicableHeaderTradeSettlement/ram:ReceivableSpecifiedTradeAccountingAccount",
  "rsm:SupplyChainTradeTransaction/ram:ApplicableHeaderTradeSettlement/ram:SpecifiedTradeAllowanceCharge/ram:CalculationPercent",
  "rsm:SupplyChainTradeTransaction/ram:ApplicableHeaderTradeSettlement/ram:SpecifiedTradeAllowanceCharge/ram:CategoryTradeTax/ram:TypeCode",
  "rsm:SupplyChainTradeTransaction/ram:ApplicableHeaderTradeSettlement/ram:SpecifiedTradePaymentTerms/ram:Description",
  "rsm:SupplyChainTradeTransaction/ram:ApplicableHeaderTradeSettlement/ram:SpecifiedTradePaymentTerms/ram:DirectDebitMandateID",
  "rsm:SupplyChainTradeTransaction/ram:ApplicableHeaderTradeSettlement/ram:SpecifiedTradeSettlementPaymentMeans/ram:Information",
  "rsm:SupplyChainTradeTransaction/ram:ApplicableHeaderTradeSettlement/ram:SpecifiedTradeSettlementPaymentMeans/ram:PayeePartyCreditorFinancialAccount/ram:AccountName",
  "rsm:SupplyChainTradeTransaction/ram:ApplicableHeaderTradeSettlement/ram:SpecifiedTradeSettlementPaymentMeans/ram:PayeeSpecifiedCreditorFinancialInstitution",
  "rsm:SupplyChainTradeTransaction/ram:IncludedSupplyChainTradeLineItem/ram:AssociatedDocumentLineDocument/ram:IncludedNote",
  "rsm:SupplyChainTradeTransaction/ram:IncludedSupplyChainTradeLineItem/ram:SpecifiedLineTradeAgreement/ram:BuyerOrderReferencedDocument",
  "rsm:SupplyChainTradeTransaction/ram:IncludedSupplyChainTradeLineItem/ram:SpecifiedLineTradeAgreement/ram:GrossPriceProductTradePrice/ram:AppliedTradeAllowanceCharge/ram:ChargeIndicator",
  "rsm:SupplyChainTradeTransaction/ram:IncludedSupplyChainTradeLineItem/ram:SpecifiedLineTradeAgreement/ram:GrossPriceProductTradePrice/ram:BasisQuantity",
  "rsm:SupplyChainTradeTransaction/ram:IncludedSupplyChainTradeLineItem/ram:SpecifiedLineTradeSettlement/ram:AdditionalReferencedDocument",
  "rsm:SupplyChainTradeTransaction/ram:IncludedSupplyChainTradeLineItem/ram:SpecifiedLineTradeSettlement/ram:ApplicableTradeTax/ram:TypeCode",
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

describe("engine over the 1,140 official inner documents, no rule registered", () => {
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
      const result = validateEn16931(document);
      expect(result.rulesRun).toBe(0);
      expect(result.failed).toEqual([]);
      expect(result.syntax).toBe(c.set === "cii" ? "CII" : "UBL");
      expect(evaluateRules(document, []).artefact).toBe("1.3.17");
      done++;
    }
    console.log(`EN 16931 official engine: ${done} of ${seen.size} cases read and bound`);
    expect(done).toBe(1140);
  });
});
