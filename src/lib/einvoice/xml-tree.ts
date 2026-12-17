import { XMLParser, XMLValidator } from "fast-xml-parser";
import { EInvoiceRefusal, MAX_EINVOICE_BYTES, type EInvoiceSource } from "@/domain/einvoice";

const MAX_DEPTH = 32;
const MAX_ATTRIBUTES = 32;
const MAX_ELEMENTS = 50_000;

const ROOTS = {
  Invoice: ["UBL", "urn:oasis:names:specification:ubl:schema:xsd:Invoice-2"],
  CreditNote: ["UBL", "urn:oasis:names:specification:ubl:schema:xsd:CreditNote-2"],
  CrossIndustryInvoice: ["CII", "urn:un:unece:uncefact:data:standard:CrossIndustryInvoice:100"],
} as const;

const KEPT_ATTRIBUTES = new Set(["currencyID", "unitCode", "format", "schemeID"]);
const REPEATING = new Set([
  "InvoiceLine",
  "CreditNoteLine",
  "IncludedSupplyChainTradeLineItem",
  "AllowanceCharge",
  "SpecifiedTradeAllowanceCharge",
  "TaxTotal",
  "TaxTotalAmount",
  "BillingReference",
  "InvoiceReferencedDocument",
  "PartyTaxScheme",
  "SpecifiedTaxRegistration",
  "PaymentMeans",
  "ClassifiedTaxCategory",
  "ApplicableTradeTax",
]);

const SKIPPED = [
  ["<!--", "-->"],
  ["<![CDATA[", "]]>"],
  ["<?", "?>"],
  ["</", ">"],
] as const;

/** The parser reads a processing instruction quote-aware. With a quote left open at the first "?>" it
 *  would end somewhere else than this scan does, and the scan would miss what lies between. */
function hasOpenQuote(text: string, from: number, to: number): boolean {
  let quote = "";
  for (let i = from; i < to; i++) {
    const char = text[i];
    if (quote) {
      if (char === quote) quote = "";
    } else if (char === '"' || char === "'") {
      quote = char;
    }
  }
  return quote !== "";
}

/** One linear pass that bounds depth, attributes and elements before the parser sees the text.
 *  Returns the first start tag, which is the root's. */
export function assertXmlShape(text: string): string | null {
  let root: string | null = null;
  let depth = 0;
  let elements = 0;
  for (let i = text.indexOf("<"); i !== -1; i = text.indexOf("<", i)) {
    const skipped = SKIPPED.find(([open]) => text.startsWith(open, i));
    if (skipped) {
      const [open, close] = skipped;
      // As the parser does: the "?" that opens an instruction can also close it ("<?>").
      const end = text.indexOf(close, i + (open === "<?" ? 1 : open.length));
      if (end === -1) break;
      if (open === "<?" && hasOpenQuote(text, i + open.length, end)) throw new EInvoiceRefusal("NOT_WELL_FORMED");
      if (open === "</") depth = Math.max(0, depth - 1);
      i = end + close.length;
      continue;
    }
    // Any other "<!" is a tag to the parser. A DOCTYPE is already refused, so nothing legitimate is left.
    if (text[i + 1] === "!") throw new EInvoiceRefusal("NOT_WELL_FORMED");
    if (++elements > MAX_ELEMENTS) throw new EInvoiceRefusal("TOO_MANY_ELEMENTS");
    const start = i;
    let quote = "";
    let attributes = 0;
    for (i++; i < text.length; i++) {
      const char = text[i];
      if (quote) {
        if (char === quote) quote = "";
      } else if (char === '"' || char === "'") {
        quote = char;
      } else if (char === "=") {
        if (++attributes > MAX_ATTRIBUTES) throw new EInvoiceRefusal("TOO_MANY_ATTRIBUTES");
      } else if (char === ">") {
        break;
      }
    }
    if (depth + 1 > MAX_DEPTH) throw new EInvoiceRefusal("TOO_DEEP");
    if (text[i - 1] !== "/") depth++;
    root ??= text.slice(start, i + 1);
  }
  return root;
}

function rootOf(tag: string | null) {
  const name = /^<([^\s/>]+)/.exec(tag ?? "")?.[1] ?? "";
  const colon = name.indexOf(":");
  const local = name.slice(colon + 1);
  const wanted = colon === -1 ? "xmlns" : `xmlns:${name.slice(0, colon)}`;
  // Sticky, so each attribute is read once; a global search would be quadratic on a long name.
  const attribute = /\s+([^\s=<>"'/]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/y;
  attribute.lastIndex = name.length + 1;
  let namespace: string | undefined;
  for (let match = attribute.exec(tag ?? ""); match; match = attribute.exec(tag ?? "")) {
    if (match[1] === wanted) namespace = match[2] ?? match[3];
  }
  if (!Object.hasOwn(ROOTS, local)) throw new EInvoiceRefusal("UNSUPPORTED_ROOT");
  const root = local as keyof typeof ROOTS;
  const [format, expected] = ROOTS[root];
  if (namespace !== expected) throw new EInvoiceRefusal("UNSUPPORTED_ROOT");
  return { format, root };
}

function decode(bytes: Uint8Array): string {
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new EInvoiceRefusal("NOT_UTF8");
  }
  const declaration = /^<\?xml\s[^?]*\?>/.exec(text)?.[0] ?? "";
  const encoding = /\sencoding\s*=\s*["']([^"']*)["']/.exec(declaration)?.[1];
  if (encoding !== undefined && encoding.toLowerCase() !== "utf-8") throw new EInvoiceRefusal("NOT_UTF8");
  return text;
}

function parse(text: string): Record<string, unknown> {
  try {
    return new XMLParser({
      ignoreAttributes: (name: string) => !KEPT_ATTRIBUTES.has(name),
      removeNSPrefix: true,
      parseTagValue: false,
      parseAttributeValue: false,
      trimValues: true,
      htmlEntities: true,
      allowBooleanAttributes: false,
      ignoreDeclaration: true,
      ignorePiTags: true,
      maxNestedTags: MAX_DEPTH,
      isArray: (name, _path, _leaf, isAttribute) => !isAttribute && REPEATING.has(name),
      // maxTotalExpansions is the only live limit once a DOCTYPE is refused; the rest keep defaults out of play.
      processEntities: {
        enabled: true,
        maxTotalExpansions: 20_000,
        maxExpandedLength: 100_000,
        maxEntitySize: 1,
        maxEntityCount: 1,
        maxExpansionDepth: 1,
      },
    }).parse(text);
  } catch {
    throw new EInvoiceRefusal("NOT_WELL_FORMED");
  }
}

function assertWellFormed(text: string): void {
  let result: unknown;
  try {
    result = XMLValidator.validate(text);
  } catch {
    result = false;
  }
  if (result !== true) throw new EInvoiceRefusal("NOT_WELL_FORMED");
}

export function readEInvoiceXml(bytes: Uint8Array): EInvoiceSource {
  if (bytes.length === 0) throw new EInvoiceRefusal("EMPTY");
  if (bytes.length > MAX_EINVOICE_BYTES) throw new EInvoiceRefusal("TOO_LARGE");
  const text = decode(bytes);
  if (/<!(DOCTYPE|ENTITY)/i.test(text)) throw new EInvoiceRefusal("DOCTYPE");
  const { format, root } = rootOf(assertXmlShape(text));
  assertWellFormed(text);
  const content = parse(text)[root];
  return { format, root, tree: typeof content === "object" && content !== null ? (content as Record<string, unknown>) : {} };
}
