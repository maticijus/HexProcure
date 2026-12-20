import { describe, expect, it } from "vitest";
import {
  EInvoiceRefusal,
  MAX_EINVOICE_LINES,
  mapEInvoice,
  type EInvoiceRule,
  type EInvoiceSource,
} from "./einvoice";

type Tree = Record<string, unknown>;

const amount = (value: string, currency = "EUR") => ({ "#text": value, "@_currencyID": currency });

function line(over: { qty?: string; price?: string; net?: string; name?: string; category?: unknown } = {}): Tree {
  const { qty = "2", price = "10.00", net = "20.00", name = "Widget" } = over;
  return {
    InvoicedQuantity: { "#text": qty, "@_unitCode": "C62" },
    LineExtensionAmount: amount(net),
    Item: {
      Name: name,
      ClassifiedTaxCategory: "category" in over ? over.category : [{ ID: "S", Percent: "19" }],
    },
    Price: { PriceAmount: amount(price) },
  };
}

const ubl = (over: Tree = {}): EInvoiceSource => ({
  format: "UBL",
  root: "Invoice",
  tree: {
    ID: "INV-1",
    IssueDate: "2026-11-01",
    DueDate: "2026-11-30",
    DocumentCurrencyCode: "EUR",
    InvoiceLine: [line()],
    ...over,
  },
});

const cii = (typeCode: unknown, settlement: Tree = {}, lines: Tree[] = [ciiLine()]): EInvoiceSource => ({
  format: "CII",
  root: "CrossIndustryInvoice",
  tree: {
    ExchangedDocument: { ID: "C-1", TypeCode: typeCode, IssueDateTime: { DateTimeString: { "#text": "20261101", "@_format": "102" } } },
    SupplyChainTradeTransaction: {
      IncludedSupplyChainTradeLineItem: lines,
      ApplicableHeaderTradeSettlement: { InvoiceCurrencyCode: "EUR", ...settlement },
    },
  },
});

function ciiLine(): Tree {
  return {
    SpecifiedTradeProduct: { Name: "Widget" },
    SpecifiedLineTradeAgreement: { NetPriceProductTradePrice: { ChargeAmount: "10.00" } },
    SpecifiedLineTradeDelivery: { BilledQuantity: "2" },
    SpecifiedLineTradeSettlement: {
      ApplicableTradeTax: [{ CategoryCode: "S", RateApplicablePercent: "19" }],
      SpecifiedTradeSettlementLineMonetarySummation: { LineTotalAmount: "20.00" },
    },
  };
}

const refusal = (source: EInvoiceSource): EInvoiceRefusal => {
  try {
    mapEInvoice(source);
  } catch (error) {
    if (error instanceof EInvoiceRefusal) return error;
    throw error;
  }
  throw new Error("expected a refusal");
};
const rule = (source: EInvoiceSource): EInvoiceRule => refusal(source).rule;
const codes = (source: EInvoiceSource) => mapEInvoice(source).warnings.map((w) => w.code);

describe("mapEInvoice", () => {
  it("converts amounts to minor units without a float", () => {
    const draft = mapEInvoice(
      ubl({
        InvoiceLine: [line({ qty: "3", price: "0.10", net: "0.30" }), line({ qty: "1", price: "19.9900", net: "19.99" })],
        LegalMonetaryTotal: { TaxExclusiveAmount: amount("20.29"), TaxInclusiveAmount: amount("24.14") },
        TaxTotal: [{ TaxAmount: amount("99", "USD") }, { TaxAmount: amount("3.850") }],
      }),
    );
    expect(draft.lines.map((l) => [l.quantity, l.unitPriceMinor, l.netMinor])).toEqual([
      [3, 10, 30],
      [1, 1999, 1999],
    ]);
    expect([draft.statedNetMinor, draft.statedTaxMinor, draft.statedGrossMinor]).toEqual([2029, 385, 2414]);
    expect(draft.warnings).toEqual([]);
  });

  it("uses the currency's own decimal places", () => {
    const draft = mapEInvoice(
      ubl({
        DocumentCurrencyCode: "jpy",
        InvoiceLine: [{ ...line(), LineExtensionAmount: "200.00", Price: { PriceAmount: "100" } }],
      }),
    );
    expect(draft.currency).toBe("JPY");
    expect(draft.lines[0].netMinor).toBe(200);
  });

  it("collapses a line with a fractional quantity or a price with extra decimals to quantity 1 at the line net", () => {
    const draft = mapEInvoice(
      ubl({
        InvoiceLine: [
          line({ qty: "2.5", price: "4.00", net: "10.00" }),
          line({ qty: "3", price: "0.3333", net: "1.00" }),
          line({ qty: "2", price: "10.00", net: "19.00" }),
          line({ qty: "0", price: "10.00", net: "0.00" }),
        ],
      }),
    );
    expect(draft.lines.map((l) => [l.quantity, l.unitPriceMinor, l.netMinor])).toEqual([
      [1, 1000, 1000],
      [1, 100, 100],
      [1, 1900, 1900],
      [1, 0, 0],
    ]);
    expect(draft.lines[0].description).toBe("Widget (qty 2.5 C62 at 4.00)");
    expect(draft.warnings).toEqual([1, 2, 3, 4].map((n) => ({ code: "LINE_COLLAPSED", line: n })));
  });

  it("collapses a line that states no quantity and no price", () => {
    const draft = mapEInvoice(ubl({ InvoiceLine: { LineExtensionAmount: "5", Item: { Name: "Fee" } } }));
    expect(draft.lines[0]).toEqual({ description: "Fee", quantity: 1, unitPriceMinor: 500, netMinor: 500, taxRateBps: null, taxCategory: null });
  });

  it("maps tax category S, L and M with a percent to the rate and every other category to null with a warning", () => {
    const categories = [
      [{ ID: "S", Percent: "19" }],
      [{ ID: "L", Percent: "7" }],
      [{ ID: "M", Percent: "4.5" }],
      [{ ID: "AE", Percent: "19" }],
      [{ ID: "S" }],
      [{ ID: "S", Percent: "x" }],
      undefined,
      [{ ID: "bad value", Percent: "19" }],
    ];
    const draft = mapEInvoice(ubl({ InvoiceLine: categories.map((category) => line({ category })) }));
    expect(draft.lines.map((l) => l.taxRateBps)).toEqual([1900, 700, 450, null, null, null, null, null]);
    expect(draft.warnings).toEqual([
      { code: "TAX_CATEGORY_NOT_STANDARD", line: 4, value: "AE" },
      { code: "TAX_RATE_UNKNOWN", line: 5 },
      { code: "TAX_RATE_UNKNOWN", line: 6 },
      { code: "TAX_RATE_UNKNOWN", line: 7 },
      { code: "TAX_CATEGORY_NOT_STANDARD", line: 8 },
    ]);
  });

  it("never maps a tax category to a rate of 0", () => {
    const categories = ["S", "L", "M", "Z", "E", "AE", "K", "G", "O"].map((ID) => [{ ID, Percent: "0" }]);
    const draft = mapEInvoice(ubl({ InvoiceLine: categories.map((category) => line({ category })) }));
    expect(draft.lines.every((l) => l.taxRateBps === null)).toBe(true);
  });

  it("leaves a line with a negative net and every document allowance or charge out, with a warning", () => {
    const source = ubl({
      InvoiceLine: [line(), line({ net: "-5.00" })],
      AllowanceCharge: [{ ChargeIndicator: "false" }, { ChargeIndicator: "true" }, { ChargeIndicator: "false" }],
      LegalMonetaryTotal: { LineExtensionAmount: "15.00" },
    });
    expect(mapEInvoice(source).lines).toHaveLength(1);
    expect(mapEInvoice(source).warnings).toEqual([
      { code: "NEGATIVE_LINE_LEFT_OUT", line: 2 },
      { code: "ALLOWANCE_LEFT_OUT" },
      { code: "CHARGE_LEFT_OUT" },
      { code: "LINES_DO_NOT_ADD_UP", value: "5.00 EUR" },
    ]);
  });

  it("reads allowances and charges of a CII document", () => {
    const source = cii("380", { SpecifiedTradeAllowanceCharge: [{ ChargeIndicator: { Indicator: "true" } }] });
    expect(codes(source)).toContain("CHARGE_LEFT_OUT");
  });

  it("leaves the credited invoice number empty when the document names more than one", () => {
    const ref = (ID: string) => ({ InvoiceDocumentReference: { ID } });
    const note = (refs: unknown[]): EInvoiceSource => ({
      ...ubl({ BillingReference: refs, CreditNoteLine: [line()] }),
      root: "CreditNote",
    });
    const two = mapEInvoice(note([ref("A"), ref("B")]));
    expect(two.creditedInvoiceNumber).toBeNull();
    expect(two.warnings).toContainEqual({ code: "MULTIPLE_CREDITED_INVOICES" });
    expect(mapEInvoice(note([ref("A")])).creditedInvoiceNumber).toBe("A");
    const ciiTwo = cii("381", { InvoiceReferencedDocument: [{ IssuerAssignedID: "A" }, { IssuerAssignedID: "B" }] });
    expect(mapEInvoice(ciiTwo).creditedInvoiceNumber).toBeNull();
  });

  it("names a credited invoice only on a credit note", () => {
    const ref = (ID: string) => ({ InvoiceDocumentReference: { ID } });
    for (const refs of [[ref("A")], [ref("A"), ref("B")]]) {
      const draft = mapEInvoice(ubl({ BillingReference: refs }));
      expect([draft.creditedInvoiceNumber, draft.warnings]).toEqual([null, []]);
    }
    const invoice = cii("380", { InvoiceReferencedDocument: [{ IssuerAssignedID: "A" }] });
    expect(mapEInvoice(invoice).creditedInvoiceNumber).toBeNull();
  });

  it("reads a charge indicator of 1 as a charge and 0 as an allowance", () => {
    expect(codes(ubl({ AllowanceCharge: [{ ChargeIndicator: "1" }] }))).toEqual(["CHARGE_LEFT_OUT"]);
    expect(codes(ubl({ AllowanceCharge: [{ ChargeIndicator: "0" }] }))).toEqual(["ALLOWANCE_LEFT_OUT"]);
  });

  it("falls back when the first element is present but empty", () => {
    for (const empty of ["", " \u200b "]) {
      const draft = mapEInvoice(
        ubl({
          DueDate: empty,
          PaymentMeans: [{ PaymentDueDate: "2026-12-01" }],
          AccountingSupplierParty: { Party: { PartyLegalEntity: { RegistrationName: empty }, PartyName: { Name: "Lantern" } } },
        }),
      );
      expect([draft.supplierName, draft.dueDate]).toEqual(["Lantern", "2026-12-01"]);
    }
  });

  it("replaces invisible and direction control characters", () => {
    const codePoints = [0x200b, 0x200f, 0x2028, 0x202e, 0x2066, 0x2069, 0xfeff];
    const draft = mapEInvoice(ubl({ ID: `A${codePoints.map((c) => String.fromCharCode(c)).join("B")}C` }));
    expect(draft.number).toBe("A B B B B B B C");
  });

  it("drops a due date before the issue date with a warning", () => {
    const draft = mapEInvoice(ubl({ DueDate: "2026-10-31" }));
    expect([draft.issueDate, draft.dueDate]).toEqual(["2026-11-01", null]);
    expect(draft.warnings).toEqual([{ code: "DUE_DATE_BEFORE_ISSUE" }]);
  });

  it("warns on a missing or unreadable date", () => {
    expect(codes(ubl({ IssueDate: undefined, DueDate: "soon" }))).toEqual(["ISSUE_DATE_MISSING", "DUE_DATE_UNREADABLE"]);
    expect(codes(ubl({ IssueDate: "2026-02-30", DueDate: undefined }))).toEqual(["ISSUE_DATE_UNREADABLE", "DUE_DATE_MISSING"]);
    const source = cii("380");
    (source.tree.ExchangedDocument as Tree).IssueDateTime = { DateTimeString: { "#text": "20261101", "@_format": "610" } };
    expect(codes(source)).toContain("ISSUE_DATE_UNREADABLE");
  });

  it("takes a UBL due date from the payment means when the root has none", () => {
    const draft = mapEInvoice(ubl({ DueDate: undefined, PaymentMeans: [{ PaymentDueDate: "2026-12-01" }] }));
    expect(draft.dueDate).toBe("2026-12-01");
  });

  it("refuses a type code other than 380 or 381", () => {
    expect(rule(ubl({ InvoiceTypeCode: "384" }))).toBe("UNSUPPORTED_TYPE_CODE");
    expect(rule(ubl({ InvoiceTypeCode: "381" }))).toBe("UNSUPPORTED_TYPE_CODE");
    expect(rule({ ...ubl({ CreditNoteTypeCode: "380" }), root: "CreditNote" })).toBe("UNSUPPORTED_TYPE_CODE");
    expect(rule(cii("389"))).toBe("UNSUPPORTED_TYPE_CODE");
    expect(rule(cii(undefined))).toBe("UNSUPPORTED_TYPE_CODE");
    expect(mapEInvoice({ ...ubl({ CreditNoteLine: [line()] }), root: "CreditNote" }).kind).toBe("CREDIT_NOTE");
  });

  it("refuses mixed currencies", () => {
    expect(rule(ubl({ InvoiceLine: [{ ...line(), LineExtensionAmount: amount("20.00", "USD") }] }))).toBe("MIXED_CURRENCIES");
    expect(rule(ubl({ InvoiceLine: [{ ...line(), Price: { PriceAmount: amount("10.00", "USD") } }] }))).toBe("MIXED_CURRENCIES");
    expect(rule(ubl({ LegalMonetaryTotal: { TaxInclusiveAmount: amount("1", "USD") } }))).toBe("MIXED_CURRENCIES");
  });

  it("refuses a header or line amount it cannot read and names the field", () => {
    const header = refusal(ubl({ LegalMonetaryTotal: { TaxExclusiveAmount: "1.005" } }));
    expect([header.rule, header.field]).toEqual(["INVALID_AMOUNT", "statedNet"]);
    expect(refusal(ubl({ LegalMonetaryTotal: { TaxInclusiveAmount: "-1" } })).field).toBe("statedGross");
    expect(refusal(ubl({ TaxTotal: { TaxAmount: "1e3" } })).field).toBe("statedTax");
    expect(refusal(ubl({ InvoiceLine: { Item: { Name: "x" } } })).field).toBe("lineNet");
  });

  it("refuses a document without a number, a currency or lines, or with too many lines", () => {
    expect(rule(ubl({ ID: "  " }))).toBe("MISSING_NUMBER");
    expect(rule(ubl({ DocumentCurrencyCode: undefined }))).toBe("MISSING_CURRENCY");
    expect(rule(ubl({ DocumentCurrencyCode: "EURO" }))).toBe("MISSING_CURRENCY");
    expect(rule(ubl({ InvoiceLine: undefined }))).toBe("NO_LINES");
    expect(rule(ubl({ InvoiceLine: Array.from({ length: MAX_EINVOICE_LINES + 1 }, () => line()) }))).toBe("TOO_MANY_LINES");
    expect(rule({ format: "CII", root: "CrossIndustryInvoice", tree: {} })).toBe("UNSUPPORTED_TYPE_CODE");
  });

  it("cleans and cuts text", () => {
    const draft = mapEInvoice(
      ubl({
        ID: ` A\u0000B${"x".repeat(200)} `,
        OrderReference: { ID: "o".repeat(200) },
        AccountingSupplierParty: { Party: { PartyName: { Name: "n".repeat(300) } } },
        InvoiceLine: [line({ qty: "1.5", price: "1".repeat(100), name: "d".repeat(600) })],
      }),
    );
    expect(draft.number).toHaveLength(100);
    expect(draft.number.startsWith("A Bx")).toBe(true);
    expect(draft.orderReference).toHaveLength(100);
    expect(draft.supplierName).toHaveLength(200);
    expect(draft.lines[0].description).toHaveLength(500);
    expect(draft.lines[0].description.endsWith(")")).toBe(true);
  });

  it("never cuts a character in half", () => {
    const draft = mapEInvoice(ubl({ ID: `${"a".repeat(99)}\u{1F600}` }));
    expect(draft.number).toBe("a".repeat(99));
  });

  it("an error message never contains file content", () => {
    for (const source of [
      ubl({ InvoiceTypeCode: "MARKER" }),
      ubl({ DocumentCurrencyCode: "MARKER" }),
      ubl({ LegalMonetaryTotal: { TaxExclusiveAmount: "MARKER" } }),
      ubl({ LegalMonetaryTotal: { TaxExclusiveAmount: amount("1", "MARKER") } }),
    ]) {
      const error = refusal(source);
      expect(`${error.message} ${error.field} ${JSON.stringify(error)} ${error.cause}`).not.toContain("MARKER");
    }
  });
});

describe("invisible formatting characters", () => {
  it.each(["\u00ad", "\u061c", "\u2060", "\u2061", "\u2062", "\u2063", "\u2064"])(
    "replaces U+%s in a draft string",
    (character) => {
      expect(mapEInvoice(ubl({ ID: `A${character}B` })).number).toBe("A B");
    },
  );
});

describe("the item name beside the description", () => {
  const described = (Name: string, Description?: string) => {
    const base = line({ name: Name });
    return mapEInvoice(ubl({ InvoiceLine: [{ ...base, Item: { ...(base.Item as Tree), Description } }] })).lines[0];
  };

  it("keeps the item name where the description says more than it", () => {
    expect(described("Desk lamp", "Black")).toMatchObject({ description: "Desk lamp - Black", name: "Desk lamp" });
  });

  it("sets no name where it equals the description", () => {
    expect(described("Desk lamp")).not.toHaveProperty("name");
    expect(described("Desk lamp", "Desk lamp")).not.toHaveProperty("name");
  });
});

describe("tax category code, allowance and charge totals, and the values of three warnings", () => {
  const allowance = (value: string, flag: string, currency = "EUR") => ({ ChargeIndicator: flag, Amount: amount(value, currency) });

  it("keeps the code of one of the ten categories on the line and null for any other", () => {
    const codes10 = ["S", "Z", "E", "AE", "K", "G", "O", "L", "M", "B"];
    const other = ["X", "s", "bad value", ""];
    const draft = mapEInvoice(
      ubl({ InvoiceLine: [...codes10, ...other].map((ID) => line({ category: [{ ID, Percent: "19" }] })) }),
    );
    expect(draft.lines.map((l) => l.taxCategory)).toEqual([...codes10, null, null, null, null]);
  });

  it("gives null for a line with no category, in both syntaxes", () => {
    expect(mapEInvoice(ubl({ InvoiceLine: [line({ category: undefined })] })).lines[0].taxCategory).toBeNull();
    const reverse = ciiLine();
    (reverse.SpecifiedLineTradeSettlement as Tree).ApplicableTradeTax = [{ CategoryCode: "AE", RateApplicablePercent: "0" }];
    expect(mapEInvoice(cii("380", {}, [reverse])).lines[0].taxCategory).toBe("AE");
  });

  it("keeps the warning TAX_CATEGORY_NOT_STANDARD as it was", () => {
    const draft = mapEInvoice(ubl({ InvoiceLine: [line({ category: [{ ID: "AE", Percent: "19" }] })] }));
    expect(draft.warnings).toEqual([{ code: "TAX_CATEGORY_NOT_STANDARD", line: 1, value: "AE" }]);
    expect(draft.lines[0].taxRateBps).toBeNull();
  });

  it("sums document level allowances and charges and names the amount left out", () => {
    const draft = mapEInvoice(
      ubl({
        AllowanceCharge: [allowance("100.00", "false"), allowance("5.50", "false"), allowance("12.25", "true")],
        LegalMonetaryTotal: { LineExtensionAmount: "20.00" },
      }),
    );
    expect(draft.allowanceTotalMinor).toBe(10550);
    expect(draft.chargeTotalMinor).toBe(1225);
    expect(draft.warnings).toEqual([
      { code: "ALLOWANCE_LEFT_OUT", value: "105.50 EUR" },
      { code: "CHARGE_LEFT_OUT", value: "12.25 EUR" },
    ]);
  });

  it("gives 0 for both totals when the document has none", () => {
    const draft = mapEInvoice(ubl());
    expect(draft.allowanceTotalMinor).toBe(0);
    expect(draft.chargeTotalMinor).toBe(0);
  });

  it("gives null for a total with an amount that cannot be read and leaves the value off its warning", () => {
    const draft = mapEInvoice(
      ubl({
        AllowanceCharge: [allowance("1.00", "false"), { ChargeIndicator: "false" }, allowance("x", "true"), allowance("2.00", "true", "USD")],
      }),
    );
    expect(draft.allowanceTotalMinor).toBeNull();
    expect(draft.chargeTotalMinor).toBeNull();
    expect(draft.warnings).toEqual([{ code: "ALLOWANCE_LEFT_OUT" }, { code: "CHARGE_LEFT_OUT" }]);
  });

  it("reads CII allowance and charge amounts", () => {
    const draft = mapEInvoice(
      cii("380", {
        SpecifiedTradeAllowanceCharge: [
          { ChargeIndicator: { Indicator: "true" }, ActualAmount: "7.00" },
          { ChargeIndicator: { Indicator: "false" }, ActualAmount: "3.00" },
        ],
      }),
    );
    expect(draft.chargeTotalMinor).toBe(700);
    expect(draft.allowanceTotalMinor).toBe(300);
    expect(draft.warnings.filter((w) => w.code.endsWith("LEFT_OUT"))).toEqual([
      { code: "ALLOWANCE_LEFT_OUT", value: "3.00 EUR" },
      { code: "CHARGE_LEFT_OUT", value: "7.00 EUR" },
    ]);
  });

  it("states the difference between the stated net and the lines with the currency's decimals", () => {
    const draft = mapEInvoice(ubl({ LegalMonetaryTotal: { LineExtensionAmount: "35.50" } }));
    expect(draft.warnings).toEqual([{ code: "LINES_DO_NOT_ADD_UP", value: "15.50 EUR" }]);
    const yenLine = {
      ...line(),
      LineExtensionAmount: amount("100", "JPY"),
      Price: { PriceAmount: amount("50", "JPY") },
    };
    const yen = mapEInvoice(
      ubl({ DocumentCurrencyCode: "JPY", InvoiceLine: [yenLine], LegalMonetaryTotal: { LineExtensionAmount: "40" } }),
    );
    expect(yen.warnings.find((w) => w.code === "LINES_DO_NOT_ADD_UP")?.value).toBe("60 JPY");
  });
});
