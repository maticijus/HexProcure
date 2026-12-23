import { describe, expect, it } from "vitest";
import { readEInvoiceXml } from "@/lib/einvoice/xml-tree";
import { validateEn16931 } from "../evaluate";

const failed = (xml: string) => validateEn16931(readEInvoiceXml(new TextEncoder().encode(xml))).failed.map((f) => f.id);

const ubl = (inner: string) =>
  `<Invoice xmlns="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2" xmlns:cac="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2" xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2">${inner}</Invoice>`;

const cii = (settlement: string) =>
  `<rsm:CrossIndustryInvoice xmlns:rsm="urn:un:unece:uncefact:data:standard:CrossIndustryInvoice:100" xmlns:ram="urn:un:unece:uncefact:data:standard:ReusableAggregateBusinessInformationEntity:100" xmlns:udt="urn:un:unece:uncefact:data:standard:UnqualifiedDataType:100"><rsm:SupplyChainTradeTransaction><ram:ApplicableHeaderTradeSettlement>${settlement}</ram:ApplicableHeaderTradeSettlement></rsm:SupplyChainTradeTransaction></rsm:CrossIndustryInvoice>`;

describe("BR-CO-19 reads the description code inside the same invoicing period", () => {
  const code = "<cac:InvoicePeriod><cbc:DescriptionCode>35</cbc:DescriptionCode></cac:InvoicePeriod>";

  it("passes a period that holds only a description code", () => {
    expect(failed(ubl(code))).not.toContain("BR-CO-19");
  });

  it("fails an empty period beside a period that holds a description code", () => {
    expect(failed(ubl(`${code}<cac:InvoicePeriod/>`))).toContain("BR-CO-19");
  });
});

describe("CII BR-CO-14", () => {
  const breakdown = "<ram:ApplicableTradeTax><ram:CalculatedAmount>19.00</ram:CalculatedAmount></ram:ApplicableTradeTax>";
  const total = (currency: string) =>
    `<ram:InvoiceCurrencyCode>EUR</ram:InvoiceCurrencyCode>${breakdown}<ram:SpecifiedTradeSettlementHeaderMonetarySummation><ram:TaxTotalAmount currencyID="${currency}">1.00</ram:TaxTotalAmount></ram:SpecifiedTradeSettlementHeaderMonetarySummation>`;

  it("fails a VAT total in the invoice currency that is not the sum", () => {
    expect(failed(cii(total("EUR")))).toContain("BR-CO-14");
  });

  it("does not run when no VAT total is in the invoice currency, so BT-110 is unbound", () => {
    expect(failed(cii(total("USD")))).not.toContain("BR-CO-14");
  });
});

describe("CII charge indicator", () => {
  const entry = (indicator: string) =>
    `<ram:SpecifiedTradeAllowanceCharge><ram:ChargeIndicator><udt:Indicator>${indicator}</udt:Indicator></ram:ChargeIndicator></ram:SpecifiedTradeAllowanceCharge>`;

  it("takes true and false", () => {
    expect(failed(cii(entry("false") + entry("true")))).toEqual(expect.arrayContaining(["BR-31", "BR-36"]));
  });

  it("does not take 0 and 1 as an allowance or a charge", () => {
    const ids = failed(cii(entry("0") + entry("1")));
    expect(ids).not.toContain("BR-31");
    expect(ids).not.toContain("BR-36");
  });
});

describe("CII charge indicator 0 in the totals", () => {
  it("leaves the entry out of the sum of allowances", () => {
    const xml = cii(
      "<ram:SpecifiedTradeAllowanceCharge><ram:ChargeIndicator><udt:Indicator>0</udt:Indicator></ram:ChargeIndicator><ram:ActualAmount>5.00</ram:ActualAmount></ram:SpecifiedTradeAllowanceCharge>" +
        "<ram:SpecifiedTradeSettlementHeaderMonetarySummation><ram:AllowanceTotalAmount>5.00</ram:AllowanceTotalAmount></ram:SpecifiedTradeSettlementHeaderMonetarySummation>",
    );
    expect(failed(xml)).toContain("BR-CO-11");
  });
});
