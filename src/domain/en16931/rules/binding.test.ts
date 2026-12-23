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

const indicatorEntry = (indicator: string, amount = "") =>
  `<ram:SpecifiedTradeAllowanceCharge><ram:ChargeIndicator><udt:Indicator>${indicator}</udt:Indicator></ram:ChargeIndicator>${amount}</ram:SpecifiedTradeAllowanceCharge>`;

describe("CII charge indicator", () => {
  it("takes true and false", () => {
    expect(failed(cii(indicatorEntry("false") + indicatorEntry("true")))).toEqual(expect.arrayContaining(["BR-31", "BR-36"]));
  });

  // In CII, the code runs BR-31 to BR-33, BR-36 to BR-38, BR-41 to BR-44, BR-CO-21 to BR-CO-24, BR-DEC-01, BR-DEC-02,
  // BR-DEC-05, BR-DEC-06, BR-DEC-24, BR-DEC-25, BR-DEC-27 and BR-DEC-28 also for the indicators `0` and `1`, and for
  // `false` or `true` with white space around it; the rule file runs them only where the text is exactly `false` or
  // `true`. The code reports more only for such an entry that has no amount, no VAT category code (document level) or no
  // reason, or more than two decimals in an amount.
  it("runs BR-31 and BR-36 for 0 and 1 too", () => {
    expect(failed(cii(indicatorEntry("0") + indicatorEntry("1")))).toEqual(expect.arrayContaining(["BR-31", "BR-36"]));
  });
});

describe("CII charge indicator 0 and 1 in the totals", () => {
  const withTotal = (indicator: string, element: string, total: string) =>
    cii(
      indicatorEntry(indicator, "<ram:ActualAmount>5.00</ram:ActualAmount>") +
        `<ram:SpecifiedTradeSettlementHeaderMonetarySummation><ram:${element}>${total}</ram:${element}></ram:SpecifiedTradeSettlementHeaderMonetarySummation>`,
    );

  it.each([
    ["0", "AllowanceTotalAmount", "BR-CO-11"],
    ["1", "ChargeTotalAmount", "BR-CO-12"],
  ])("sums an entry with indicator %s into %s", (indicator, element, rule) => {
    expect(failed(withTotal(indicator, element, "5.00"))).not.toContain(rule);
    expect(failed(withTotal(indicator, element, "6.00"))).toContain(rule);
  });
});

describe("UBL currencyID on a period description code", () => {
  it("counts once for BR-CL-03", () => {
    const xml = ubl('<cac:InvoicePeriod><cbc:DescriptionCode currencyID="ZZZ">35</cbc:DescriptionCode></cac:InvoicePeriod>');
    const result = validateEn16931(readEInvoiceXml(new TextEncoder().encode(xml)));
    expect(result.failed.find((f) => f.id === "BR-CL-03")?.count).toBe(1);
  });
});
