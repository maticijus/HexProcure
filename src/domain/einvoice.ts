import { isValidIsoDate } from "./dates";
import { TAX_CATEGORY_CODES } from "./en16931/codelists/lists";
import { parsePercentToBps } from "./invoice-tax";
import { currencyDigits, MAX_MINOR_AMOUNT, Money, parseMajorAmount } from "./money";

export const MAX_EINVOICE_BYTES = 5 * 1024 * 1024;
export const MAX_EINVOICE_LINES = 500;

const REFUSALS = {
  EMPTY: "The file is empty.",
  TOO_LARGE: "The file is larger than 5 MiB.",
  NOT_UTF8: "The file is not UTF-8 text.",
  DOCTYPE: "Files with a DOCTYPE or an entity declaration are not accepted.",
  TOO_DEEP: "The XML is nested too deeply.",
  TOO_MANY_ATTRIBUTES: "An XML element has too many attributes.",
  TOO_MANY_ELEMENTS: "The XML has too many elements.",
  PROCESSING_INSTRUCTION: "Processing instructions are not accepted, only a short XML declaration at the start.",
  UNSUPPORTED_ROOT: "The file is not a UBL invoice, a UBL credit note or a CII invoice.",
  NOT_WELL_FORMED: "The XML is not well formed.",
  UNSUPPORTED_TYPE_CODE: "The document type code is not supported.",
  MIXED_CURRENCIES: "The document mixes currencies.",
  MISSING_NUMBER: "The document has no number.",
  MISSING_CURRENCY: "The document has no usable currency.",
  INVALID_AMOUNT: "An amount in the document cannot be read.",
  NO_LINES: "The document has no lines.",
  TOO_MANY_LINES: "The document has more than 500 lines.",
  CURRENCY_MISMATCH_ORDER: "The file is in another currency than the purchase order it names.",
  CURRENCY_MISMATCH_CREDITED_INVOICE: "The file is in another currency than the invoice it credits.",
  TIME_LIMIT: "Reading the file took longer than the server allows.",
} as const;

export type EInvoiceRule = keyof typeof REFUSALS;
export const EINVOICE_RULES = Object.keys(REFUSALS) as EInvoiceRule[];
export type EInvoiceField = "statedNet" | "statedTax" | "statedGross" | "lineNet";

export class EInvoiceRefusal extends Error {
  constructor(
    readonly rule: EInvoiceRule,
    readonly field?: EInvoiceField,
  ) {
    super(REFUSALS[rule]);
    this.name = "EInvoiceRefusal";
  }
}

export interface EInvoiceSource {
  format: "UBL" | "CII";
  root: "Invoice" | "CreditNote" | "CrossIndustryInvoice";
  /** Content of the root element: prefixes removed, repeated elements as arrays, attributes as "@_name". */
  tree: Record<string, unknown>;
}

export type EInvoiceWarningCode =
  | "LINE_COLLAPSED"
  | "NEGATIVE_LINE_LEFT_OUT"
  | "ALLOWANCE_LEFT_OUT"
  | "CHARGE_LEFT_OUT"
  | "LINES_DO_NOT_ADD_UP"
  | "TAX_CATEGORY_NOT_STANDARD"
  | "TAX_RATE_UNKNOWN"
  | "MULTIPLE_CREDITED_INVOICES"
  | "ISSUE_DATE_MISSING"
  | "ISSUE_DATE_UNREADABLE"
  | "DUE_DATE_MISSING"
  | "DUE_DATE_UNREADABLE"
  | "DUE_DATE_BEFORE_ISSUE";

export interface EInvoiceWarning {
  code: EInvoiceWarningCode;
  /** Position of the line in the file, from 1. */
  line?: number;
  value?: string;
}

export interface EInvoiceLine {
  description: string;
  /** The item name alone, set only where the description says more than it: the second key of an exact match. */
  name?: string;
  quantity: number;
  unitPriceMinor: number;
  netMinor: number;
  taxRateBps: number | null;
  /** The code of the file when it is one of the ten the invoice line column holds, else null. */
  taxCategory: string | null;
}

export interface EInvoiceDraft {
  format: "UBL" | "CII";
  kind: "INVOICE" | "CREDIT_NOTE";
  number: string;
  issueDate: string | null;
  dueDate: string | null;
  currency: string;
  supplierName: string | null;
  supplierTaxId: string | null;
  buyerName: string | null;
  orderReference: string | null;
  creditedInvoiceNumber: string | null;
  statedNetMinor: number | null;
  statedTaxMinor: number | null;
  statedGrossMinor: number | null;
  /** Sum of the document level allowances and charges; null when one amount cannot be read. */
  allowanceTotalMinor: number | null;
  chargeTotalMinor: number | null;
  lines: EInvoiceLine[];
  warnings: EInvoiceWarning[];
}

export { TAX_CATEGORY_CODES };

const all = (node: unknown): unknown[] => (node === undefined ? [] : Array.isArray(node) ? node : [node]);

/** First node at the end of a path of element names; own properties only. */
function at(node: unknown, ...path: string[]): unknown {
  let current = all(node)[0];
  for (const key of path) {
    if (typeof current !== "object" || current === null || !Object.hasOwn(current, key)) return undefined;
    current = all((current as Record<string, unknown>)[key])[0];
  }
  return current;
}

function each(node: unknown, ...path: string[]): unknown[] {
  const last = path[path.length - 1];
  const parent = at(node, ...path.slice(0, -1));
  return typeof parent === "object" && parent !== null && Object.hasOwn(parent, last)
    ? all((parent as Record<string, unknown>)[last])
    : [];
}

const raw = (node: unknown): string => {
  const value = typeof node === "string" ? node : at(node, "#text");
  return typeof value === "string" ? value.trim() : "";
};
const attr = (node: unknown, name: string) => raw(at(node, `@_${name}`));

const clean = (value: string, max: number) =>
  value
    .replace(/[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u200b-\u200f\u2028-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/g, " ")
    .trim()
    .slice(0, max)
    .replace(/[\ud800-\udbff]$/, "")
    .trim();
const optional = (node: unknown, max: number) => clean(raw(node), max) || null;
const filled = (first: unknown, second: unknown) => (optional(first, 200) ? first : second);

function assertCurrency(node: unknown, currency: string): void {
  const stated = attr(node, "currencyID");
  if (stated !== "" && stated.toUpperCase() !== currency) throw new EInvoiceRefusal("MIXED_CURRENCIES");
}

function toMinor(text: string, currency: string): number | null {
  const digits = currencyDigits(currency);
  const [whole, fraction, ...rest] = text.split(".");
  let kept = fraction ?? "";
  while (kept.length > digits && kept.endsWith("0")) kept = kept.slice(0, -1);
  const stripped = fraction === undefined || rest.length > 0 || fraction === "" ? text : kept ? `${whole}.${kept}` : whole;
  const parsed = parseMajorAmount(stripped, currency, { allowZero: true });
  return parsed.ok ? parsed.minor : null;
}

/** Major unit text with the currency, from integer minor units: "100.00 NOK". */
function describeMinor(minor: number, currency: string): string {
  const digits = currencyDigits(currency);
  const text = String(Math.abs(minor)).padStart(digits + 1, "0");
  const whole = digits === 0 ? text : text.slice(0, -digits);
  return `${minor < 0 ? "-" : ""}${digits === 0 ? whole : `${whole}.${text.slice(-digits)}`} ${currency}`;
}

/** Sum of the amounts of one kind; null when one cannot be read or is in another currency. */
function sumCharges(amounts: unknown[], currency: string): number | null {
  let sum = 0;
  for (const node of amounts) {
    const stated = attr(node, "currencyID");
    const minor = stated !== "" && stated.toUpperCase() !== currency ? null : toMinor(raw(node), currency);
    if (minor === null || !Number.isSafeInteger(sum + minor)) return null;
    sum += minor;
  }
  return sum;
}

function headerAmount(node: unknown, currency: string, field: EInvoiceField): number | null {
  if (node === undefined) return null;
  assertCurrency(node, currency);
  const minor = toMinor(raw(node), currency);
  if (minor === null) throw new EInvoiceRefusal("INVALID_AMOUNT", field);
  return minor;
}

interface SourceLine {
  /** Item name alone. */
  name: string;
  /** Item name and item description. */
  text: string;
  quantity: unknown;
  price: unknown;
  net: unknown;
  category: string;
  percent: string;
}

interface Header {
  number: unknown;
  kind: "INVOICE" | "CREDIT_NOTE";
  issueDate: string;
  dueDate: string;
  currency: unknown;
  supplierName: unknown;
  supplierTaxId: unknown;
  buyerName: unknown;
  orderReference: unknown;
  credited: string[];
  net: unknown;
  tax: unknown[];
  gross: unknown;
  chargeFlags: string[];
  /** The amount node of each document allowance or charge, in the order of chargeFlags. */
  chargeAmounts: unknown[];
  lines: SourceLine[];
}

function ublKind({ root, tree }: EInvoiceSource): "INVOICE" | "CREDIT_NOTE" {
  const [element, expected, kind] =
    root === "CreditNote"
      ? (["CreditNoteTypeCode", "381", "CREDIT_NOTE"] as const)
      : (["InvoiceTypeCode", "380", "INVOICE"] as const);
  const code = at(tree, element);
  if (code !== undefined && raw(code) !== expected) throw new EInvoiceRefusal("UNSUPPORTED_TYPE_CODE");
  return kind;
}

function partyName(party: unknown): unknown {
  return filled(at(party, "PartyLegalEntity", "RegistrationName"), at(party, "PartyName", "Name"));
}

function ublHeader(source: EInvoiceSource): Header {
  const { tree, root } = source;
  const kind = ublKind(source);
  const supplier = at(tree, "AccountingSupplierParty", "Party");
  const taxSchemes = each(supplier, "PartyTaxScheme");
  const vat = taxSchemes.find((s) => raw(at(s, "TaxScheme", "ID")) === "VAT") ?? taxSchemes[0];
  const [lineName, quantityName] =
    root === "CreditNote" ? ["CreditNoteLine", "CreditedQuantity"] : ["InvoiceLine", "InvoicedQuantity"];
  const totals = at(tree, "LegalMonetaryTotal");
  return {
    number: at(tree, "ID"),
    kind,
    issueDate: raw(at(tree, "IssueDate")),
    dueDate: raw(filled(at(tree, "DueDate"), at(tree, "PaymentMeans", "PaymentDueDate"))),
    currency: at(tree, "DocumentCurrencyCode"),
    supplierName: partyName(supplier),
    supplierTaxId: at(vat, "CompanyID"),
    buyerName: partyName(at(tree, "AccountingCustomerParty", "Party")),
    orderReference: at(tree, "OrderReference", "ID"),
    credited: each(tree, "BillingReference").map((r) => raw(at(r, "InvoiceDocumentReference", "ID"))),
    net: at(totals, "TaxExclusiveAmount") ?? at(totals, "LineExtensionAmount"),
    tax: each(tree, "TaxTotal").flatMap((t) => each(t, "TaxAmount")),
    gross: at(totals, "TaxInclusiveAmount"),
    chargeFlags: each(tree, "AllowanceCharge").map((c) => raw(at(c, "ChargeIndicator"))),
    chargeAmounts: each(tree, "AllowanceCharge").map((c) => at(c, "Amount")),
    lines: each(tree, lineName).map((l) => ({
      name: raw(at(l, "Item", "Name")),
      text: [...new Set([raw(at(l, "Item", "Name")), raw(at(l, "Item", "Description"))].filter(Boolean))].join(" - "),
      quantity: at(l, quantityName),
      price: at(l, "Price", "PriceAmount"),
      net: at(l, "LineExtensionAmount"),
      category: raw(at(l, "Item", "ClassifiedTaxCategory", "ID")),
      percent: raw(at(l, "Item", "ClassifiedTaxCategory", "Percent")),
    })),
  };
}

/** CII format 102 is YYYYMMDD; anything else is left as written, so the date check rejects it. */
function ciiDate(node: unknown): string {
  const value = raw(node);
  const match = attr(node, "format") === "102" ? /^(\d{4})(\d{2})(\d{2})$/.exec(value) : null;
  return match ? `${match[1]}-${match[2]}-${match[3]}` : value && `format:${value}`;
}

function ciiHeader({ tree }: EInvoiceSource): Header {
  const document = at(tree, "ExchangedDocument");
  const code = raw(at(document, "TypeCode"));
  if (code !== "380" && code !== "381") throw new EInvoiceRefusal("UNSUPPORTED_TYPE_CODE");
  const transaction = at(tree, "SupplyChainTradeTransaction");
  const agreement = at(transaction, "ApplicableHeaderTradeAgreement");
  const settlement = at(transaction, "ApplicableHeaderTradeSettlement");
  const totals = at(settlement, "SpecifiedTradeSettlementHeaderMonetarySummation");
  const seller = at(agreement, "SellerTradeParty");
  const registrations = each(seller, "SpecifiedTaxRegistration").map((r) => at(r, "ID"));
  return {
    number: at(document, "ID"),
    kind: code === "381" ? "CREDIT_NOTE" : "INVOICE",
    issueDate: ciiDate(at(document, "IssueDateTime", "DateTimeString")),
    dueDate: ciiDate(at(settlement, "SpecifiedTradePaymentTerms", "DueDateDateTime", "DateTimeString")),
    currency: at(settlement, "InvoiceCurrencyCode"),
    supplierName: at(seller, "Name"),
    supplierTaxId: registrations.find((id) => attr(id, "schemeID") === "VA") ?? registrations[0],
    buyerName: at(agreement, "BuyerTradeParty", "Name"),
    orderReference: at(agreement, "BuyerOrderReferencedDocument", "IssuerAssignedID"),
    credited: each(settlement, "InvoiceReferencedDocument").map((r) => raw(at(r, "IssuerAssignedID"))),
    net: at(totals, "TaxBasisTotalAmount") ?? at(totals, "LineTotalAmount"),
    tax: each(totals, "TaxTotalAmount"),
    gross: at(totals, "GrandTotalAmount"),
    chargeFlags: each(settlement, "SpecifiedTradeAllowanceCharge").map((c) => raw(at(c, "ChargeIndicator", "Indicator"))),
    chargeAmounts: each(settlement, "SpecifiedTradeAllowanceCharge").map((c) => at(c, "ActualAmount")),
    lines: each(transaction, "IncludedSupplyChainTradeLineItem").map((l) => {
      const lineSettlement = at(l, "SpecifiedLineTradeSettlement");
      return {
        name: raw(at(l, "SpecifiedTradeProduct", "Name")),
        text: raw(at(l, "SpecifiedTradeProduct", "Name")),
        quantity: at(l, "SpecifiedLineTradeDelivery", "BilledQuantity"),
        price: at(l, "SpecifiedLineTradeAgreement", "NetPriceProductTradePrice", "ChargeAmount"),
        net: at(lineSettlement, "SpecifiedTradeSettlementLineMonetarySummation", "LineTotalAmount"),
        category: raw(at(lineSettlement, "ApplicableTradeTax", "CategoryCode")),
        percent: raw(at(lineSettlement, "ApplicableTradeTax", "RateApplicablePercent")),
      };
    }),
  };
}

function taxRate(line: SourceLine, position: number, warnings: EInvoiceWarning[]): number | null {
  if (line.category && !["S", "L", "M"].includes(line.category)) {
    const value = /^[A-Z]{1,3}$/.test(line.category) ? { value: line.category } : {};
    warnings.push({ code: "TAX_CATEGORY_NOT_STANDARD", line: position, ...value });
    return null;
  }
  const percent = parsePercentToBps(line.percent);
  if (line.category && percent.ok && percent.bps > 0) return percent.bps;
  warnings.push({ code: "TAX_RATE_UNKNOWN", line: position });
  return null;
}

/** The line, or null when it has a negative net and is left out. */
function mapLine(line: SourceLine, position: number, currency: string, warnings: EInvoiceWarning[]): EInvoiceLine | null {
  assertCurrency(line.net, currency);
  assertCurrency(line.price, currency);
  if (raw(line.net).startsWith("-")) {
    warnings.push({ code: "NEGATIVE_LINE_LEFT_OUT", line: position });
    return null;
  }
  const netMinor = toMinor(raw(line.net), currency);
  if (netMinor === null) throw new EInvoiceRefusal("INVALID_AMOUNT", "lineNet");

  const quantityText = raw(line.quantity);
  const quantity = /^\d+(\.0*)?$/.test(quantityText) ? Number(quantityText) : 0;
  const unitPrice = toMinor(raw(line.price), currency);
  const exact = quantity > 0 && quantity <= MAX_MINOR_AMOUNT && unitPrice !== null && quantity * unitPrice === netMinor;

  let suffix = "";
  if (!exact) {
    warnings.push({ code: "LINE_COLLAPSED", line: position });
    const part = (text: string) => clean(text, 40);
    const stated = [
      quantityText && `qty ${part(quantityText)}`,
      attr(line.quantity, "unitCode") && part(attr(line.quantity, "unitCode")),
      raw(line.price) && `at ${part(raw(line.price))}`,
    ].filter(Boolean);
    if (stated.length > 0) suffix = ` (${stated.join(" ")})`;
  }
  const description = `${clean(line.text, 500 - suffix.length)}${suffix}`.trim();
  const name = clean(line.name, 500);
  return {
    description,
    ...(name && name !== description ? { name } : {}),
    quantity: exact ? quantity : 1,
    unitPriceMinor: exact ? unitPrice : netMinor,
    netMinor,
    taxRateBps: taxRate(line, position, warnings),
    taxCategory: (TAX_CATEGORY_CODES as readonly string[]).includes(line.category) ? line.category : null,
  };
}

function dates(header: Header, warnings: EInvoiceWarning[]) {
  const read = (value: string, name: "ISSUE" | "DUE") => {
    if (isValidIsoDate(value)) return value;
    warnings.push({ code: `${name}_DATE_${value ? "UNREADABLE" : "MISSING"}` });
    return null;
  };
  const issueDate = read(header.issueDate, "ISSUE");
  let dueDate = read(header.dueDate, "DUE");
  if (issueDate && dueDate && dueDate < issueDate) {
    warnings.push({ code: "DUE_DATE_BEFORE_ISSUE" });
    dueDate = null;
  }
  return { issueDate, dueDate };
}

function documentCurrency(node: unknown): string {
  try {
    return Money.of(0, raw(node)).currency;
  } catch {
    throw new EInvoiceRefusal("MISSING_CURRENCY");
  }
}

export function mapEInvoice(source: EInvoiceSource): EInvoiceDraft {
  const header = source.format === "UBL" ? ublHeader(source) : ciiHeader(source);
  const number = optional(header.number, 100);
  if (!number) throw new EInvoiceRefusal("MISSING_NUMBER");
  const currency = documentCurrency(header.currency);
  if (header.lines.length === 0) throw new EInvoiceRefusal("NO_LINES");
  if (header.lines.length > MAX_EINVOICE_LINES) throw new EInvoiceRefusal("TOO_MANY_LINES");

  const warnings: EInvoiceWarning[] = [];
  const { issueDate, dueDate } = dates(header, warnings);
  const lines = header.lines.flatMap((l, i) => mapLine(l, i + 1, currency, warnings) ?? []);
  // xsd:boolean also allows 1 and 0.
  const charges = header.chargeFlags.map((flag) => flag === "true" || flag === "1");
  if (charges.includes(false)) warnings.push({ code: "ALLOWANCE_LEFT_OUT" });
  if (charges.includes(true)) warnings.push({ code: "CHARGE_LEFT_OUT" });
  const allowanceTotalMinor = sumCharges(header.chargeAmounts.filter((_, i) => !charges[i]), currency);
  const chargeTotalMinor = sumCharges(header.chargeAmounts.filter((_, i) => charges[i]), currency);

  const statedNetMinor = headerAmount(header.net, currency, "statedNet");
  const ownTax = header.tax.find((t) => ["", currency].includes(attr(t, "currencyID").toUpperCase()));
  const statedTaxMinor = headerAmount(ownTax, currency, "statedTax");
  const statedGrossMinor = headerAmount(header.gross, currency, "statedGross");
  const linesMinor = lines.reduce((sum, l) => sum + l.netMinor, 0);
  if (statedNetMinor !== null && linesMinor !== statedNetMinor) {
    warnings.push({ code: "LINES_DO_NOT_ADD_UP" });
  }
  const credited = header.kind === "CREDIT_NOTE" ? header.credited.filter(Boolean) : [];
  if (credited.length > 1) warnings.push({ code: "MULTIPLE_CREDITED_INVOICES" });

  const valueOf = (code: EInvoiceWarningCode): number | null =>
    code === "ALLOWANCE_LEFT_OUT"
      ? allowanceTotalMinor
      : code === "CHARGE_LEFT_OUT"
        ? chargeTotalMinor
        : code === "LINES_DO_NOT_ADD_UP" && statedNetMinor !== null
          ? Math.abs(statedNetMinor - linesMinor)
          : null;
  /** The three warnings that name an amount get it as major unit text with the currency. */
  const named = warnings.map((w) => {
    const minor = valueOf(w.code);
    return minor === null ? w : { ...w, value: describeMinor(minor, currency) };
  });

  return {
    format: source.format,
    kind: header.kind,
    number,
    issueDate,
    dueDate,
    currency,
    supplierName: optional(header.supplierName, 200),
    supplierTaxId: optional(header.supplierTaxId, 100),
    buyerName: optional(header.buyerName, 200),
    orderReference: optional(header.orderReference, 100),
    creditedInvoiceNumber: credited.length === 1 ? clean(credited[0], 100) || null : null,
    statedNetMinor,
    statedTaxMinor,
    statedGrossMinor,
    allowanceTotalMinor,
    chargeTotalMinor,
    lines,
    warnings: named,
  };
}
