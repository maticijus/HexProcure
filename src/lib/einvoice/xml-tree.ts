import { XMLParser, XMLValidator } from "fast-xml-parser";
import { EInvoiceRefusal, MAX_EINVOICE_BYTES } from "@/domain/einvoice";
import type { EInvoiceDocument, XmlNode } from "@/domain/en16931/model";

const MAX_DEPTH = 32;
const MAX_ATTRIBUTES = 32;
const MAX_ELEMENTS = 50_000;

const ROOTS = {
  Invoice: ["UBL", "urn:oasis:names:specification:ubl:schema:xsd:Invoice-2"],
  CreditNote: ["UBL", "urn:oasis:names:specification:ubl:schema:xsd:CreditNote-2"],
  CrossIndustryInvoice: ["CII", "urn:un:unece:uncefact:data:standard:CrossIndustryInvoice:100"],
} as const;

// Attributes of the node tree (Gate A decision 10) and, a subset of them, of the object `tree` of the mapper.
const NODE_ATTRIBUTES = new Set(["currencyID", "unitCode", "format", "schemeID", "listID", "mimeCode"]);
const TREE_ATTRIBUTES = new Set(["currencyID", "unitCode", "format", "schemeID"]);

const UBL = "urn:oasis:names:specification:ubl:schema:xsd:";
const CII = "urn:un:unece:uncefact:data:standard:";
// Namespace to canonical prefix, per syntax. An element in any other namespace is left out and counted.
const SYNTAX_NAMESPACES = {
  UBL: new Map([
    [`${UBL}Invoice-2`, "ubl"],
    [`${UBL}CreditNote-2`, "cn"],
    [`${UBL}CommonAggregateComponents-2`, "cac"],
    [`${UBL}CommonBasicComponents-2`, "cbc"],
    [`${UBL}CommonExtensionComponents-2`, "ext"],
  ]),
  CII: new Map([
    [`${CII}CrossIndustryInvoice:100`, "rsm"],
    [`${CII}ReusableAggregateBusinessInformationEntity:100`, "ram"],
    [`${CII}UnqualifiedDataType:100`, "udt"],
    [`${CII}QualifiedDataType:100`, "qdt"],
  ]),
} as const;
const XML_NAMESPACE = "http://www.w3.org/XML/1998/namespace";
const MAX_FOREIGN_SAMPLES = 10;
const ATTRIBUTE_PREFIX = "@_";
const ATTRIBUTES_KEY = ":@";
const TEXT_KEY = "#text";
const SAFE_NAME = /^[A-Za-z][A-Za-z0-9:._-]{0,80}$/;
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
] as const;

const MAX_DECLARATION = 256;
// No "?", "<" or ">" in a value, so the declaration cannot end anywhere else for the parser.
const DECLARATION = /^<\?xml(?=\s)(?:\s+[a-z]+\s*=\s*(?:"[^"<>?]*"|'[^'<>?]*'))*\s*\?>/;

// All sticky, so each character of a tag is read a bounded number of times.
const TAG_NAME = /<[^\s<>"'/=]+/y;
const ATTRIBUTE = /\s+[^\s<>"'/=]+(\s*=\s*(?:"[^"]*"|'[^']*'))?/y;
const TAG_END = /\s*\/?>/y;
const CLOSING_TAG = /<\/[^\s<>"'/=]+\s*>/y;

/** Index after a match that starts at `from`. Anything else is not XML the parser may see. */
function after(pattern: RegExp, text: string, from: number): number {
  pattern.lastIndex = from;
  if (!pattern.test(text)) throw new EInvoiceRefusal("NOT_WELL_FORMED");
  return pattern.lastIndex;
}

/** The package splits whatever stands in a tag into attributes, quoted or not. So a tag passes only
 *  in its strict form, where the package and this scan end it at the same place. */
function startTagEnd(text: string, from: number): number {
  let i = after(TAG_NAME, text, from);
  let attributes = 0;
  let bare = false;
  ATTRIBUTE.lastIndex = i;
  for (let match = ATTRIBUTE.exec(text); match; match = ATTRIBUTE.exec(text)) {
    if (++attributes > MAX_ATTRIBUTES) throw new EInvoiceRefusal("TOO_MANY_ATTRIBUTES");
    bare ||= match[1] === undefined;
    i = ATTRIBUTE.lastIndex;
  }
  if (bare) throw new EInvoiceRefusal("NOT_WELL_FORMED");
  return after(TAG_END, text, i);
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
      const end = text.indexOf(close, i + open.length);
      if (end === -1) break;
      i = end + close.length;
    } else if (text[i + 1] === "?") {
      // The package reads attributes out of every instruction, so only a short declaration passes.
      const declaration = i === 0 ? DECLARATION.exec(text.slice(0, MAX_DECLARATION)) : null;
      if (!declaration) throw new EInvoiceRefusal("PROCESSING_INSTRUCTION");
      i = declaration[0].length;
    } else if (text[i + 1] === "/") {
      i = after(CLOSING_TAG, text, i);
      depth = Math.max(0, depth - 1);
    } else {
      // Also every "<!" left over: a DOCTYPE is already refused, so nothing legitimate is left.
      if (text[i + 1] === "!") throw new EInvoiceRefusal("NOT_WELL_FORMED");
      if (++elements > MAX_ELEMENTS) throw new EInvoiceRefusal("TOO_MANY_ELEMENTS");
      const end = startTagEnd(text, i);
      if (depth + 1 > MAX_DEPTH) throw new EInvoiceRefusal("TOO_DEEP");
      if (text[end - 2] !== "/") depth++;
      root ??= text.slice(i, end);
      i = end;
    }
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

type RawNode = Record<string, unknown>;

function parse(text: string): RawNode[] {
  try {
    return new XMLParser({
      // Declarations are read for the namespaces and not kept; of the rest only the allowlist is.
      ignoreAttributes: (name: string) => !(NODE_ATTRIBUTES.has(name) || name === "xmlns" || name.startsWith("xmlns:")),
      preserveOrder: true,
      parseTagValue: false,
      parseAttributeValue: false,
      trimValues: true,
      htmlEntities: true,
      allowBooleanAttributes: false,
      ignoreDeclaration: true,
      ignorePiTags: true,
      maxNestedTags: MAX_DEPTH,
      // maxTotalExpansions is the only live limit once a DOCTYPE is refused; the rest keep defaults out of play.
      processEntities: {
        enabled: true,
        maxTotalExpansions: 20_000,
        maxExpandedLength: 100_000,
        maxEntitySize: 1,
        maxEntityCount: 1,
        maxExpansionDepth: 1,
      },
    }).parse(text) as RawNode[];
  } catch {
    throw new EInvoiceRefusal("NOT_WELL_FORMED");
  }
}

/** The prefix declarations of an element and of the ones above it. Only an element that declares something makes a new one. */
interface Scope {
  readonly prefixes: ReadonlyMap<string, string>;
  readonly fallback: string | undefined;
  readonly parent: Scope | null;
}
const EMPTY_SCOPE: Scope = { prefixes: new Map(), fallback: undefined, parent: null };

function lookup(scope: Scope, prefix: string): string | undefined {
  for (let s: Scope | null = scope; s; s = s.parent) {
    const found = s.prefixes.get(prefix);
    if (found !== undefined) return found;
  }
  return undefined;
}

function declare(parent: Scope, attributes: Record<string, unknown>): Scope {
  let prefixes: Map<string, string> | null = null;
  let fallback = parent.fallback;
  for (const [key, value] of Object.entries(attributes)) {
    const name = key.slice(ATTRIBUTE_PREFIX.length);
    if (name !== "xmlns" && !name.startsWith("xmlns:")) continue;
    const uri = String(value);
    if (name === "xmlns") {
      fallback = uri === "" ? undefined : uri;
      continue;
    }
    const prefix = name.slice("xmlns:".length);
    // XML 1.0: a prefix is never bound to nothing, and xml and xmlns are not for a file to bind.
    if (prefix === "" || prefix === "xml" || prefix === "xmlns" || uri === "") throw new EInvoiceRefusal("NOT_WELL_FORMED");
    (prefixes ??= new Map()).set(prefix, uri);
  }
  return prefixes === null && fallback === parent.fallback ? parent : { prefixes: prefixes ?? new Map(), fallback, parent };
}

/** The canonical name of an element, or null when its namespace is not one of its syntax. */
function canonicalName(qname: string, scope: Scope, namespaces: ReadonlyMap<string, string>): string | null {
  const colon = qname.indexOf(":");
  if (colon !== -1 && qname.indexOf(":", colon + 1) !== -1) throw new EInvoiceRefusal("NOT_WELL_FORMED");
  const prefix = colon === -1 ? "" : qname.slice(0, colon);
  const local = qname.slice(colon + 1);
  if (local === "" || prefix === "xmlns") throw new EInvoiceRefusal("NOT_WELL_FORMED");
  let uri: string | undefined;
  if (prefix === "") uri = scope.fallback;
  else if (prefix === "xml") uri = XML_NAMESPACE;
  else {
    uri = lookup(scope, prefix);
    if (uri === undefined) throw new EInvoiceRefusal("NOT_WELL_FORMED");
  }
  const canonical = uri === undefined ? undefined : namespaces.get(uri);
  return canonical === undefined ? null : `${canonical}:${local}`;
}

/** Below a left out element nothing is kept, but a prefix with no declaration is still refused there. */
function assertPrefixes(items: RawNode[], scope: Scope, namespaces: ReadonlyMap<string, string>): void {
  for (const item of items) {
    const qname = Object.keys(item).find((key) => key !== ATTRIBUTES_KEY && key !== TEXT_KEY);
    if (qname === undefined) continue;
    const inner = declare(scope, (item[ATTRIBUTES_KEY] ?? {}) as Record<string, unknown>);
    canonicalName(qname, inner, namespaces);
    assertPrefixes(item[qname] as RawNode[], inner, namespaces);
  }
}

interface Walk {
  readonly namespaces: ReadonlyMap<string, string>;
  count: number;
  samples: string[];
}

function children(items: RawNode[], scope: Scope, walk: Walk): XmlNode[] {
  const out: XmlNode[] = [];
  for (const item of items) {
    const qname = Object.keys(item).find((key) => key !== ATTRIBUTES_KEY && key !== TEXT_KEY);
    if (qname === undefined) continue;
    const raw = (item[ATTRIBUTES_KEY] ?? {}) as Record<string, unknown>;
    const inner = declare(scope, raw);
    const name = canonicalName(qname, inner, walk.namespaces);
    if (name === null) {
      walk.count++;
      if (walk.samples.length < MAX_FOREIGN_SAMPLES) walk.samples.push(SAFE_NAME.test(qname) ? qname : "?");
      assertPrefixes(item[qname] as RawNode[], inner, walk.namespaces);
      continue;
    }
    const attrs: Record<string, string> = {};
    for (const [key, value] of Object.entries(raw)) {
      const attribute = key.slice(ATTRIBUTE_PREFIX.length);
      if (NODE_ATTRIBUTES.has(attribute)) attrs[attribute] = String(value);
    }
    const body = item[qname] as RawNode[];
    out.push({
      name,
      attrs,
      text: body.map((part) => (TEXT_KEY in part ? String(part[TEXT_KEY]) : "")).join(""),
      children: children(body, inner, walk),
    });
  }
  return out;
}

const localName = (name: string) => name.slice(name.indexOf(":") + 1);

/** Own property even for a name such as __proto__. */
function put(target: Record<string, unknown>, key: string, value: unknown): void {
  Object.defineProperty(target, key, { value, enumerable: true, writable: true, configurable: true });
}

/** The object `tree` the mapper reads, in the shape the package gave before: prefixes removed, a repeated name
 *  (and every name of REPEATING) an array, an element with neither children nor attributes its text. */
function toTree(node: XmlNode): unknown {
  const attributes = Object.entries(node.attrs).filter(([name]) => TREE_ATTRIBUTES.has(name));
  if (node.children.length === 0 && attributes.length === 0) return node.text;
  const tree: Record<string, unknown> = {};
  for (const [name, value] of attributes) put(tree, `${ATTRIBUTE_PREFIX}${name}`, value);
  if (node.text !== "") put(tree, TEXT_KEY, node.text);
  const grouped = new Map<string, unknown[]>();
  for (const child of node.children) {
    const key = localName(child.name);
    const list = grouped.get(key) ?? [];
    list.push(toTree(child));
    grouped.set(key, list);
  }
  for (const [key, list] of grouped) put(tree, key, list.length === 1 && !REPEATING.has(key) ? list[0] : list);
  return tree;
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

export function readEInvoiceXml(bytes: Uint8Array): EInvoiceDocument {
  if (bytes.length === 0) throw new EInvoiceRefusal("EMPTY");
  if (bytes.length > MAX_EINVOICE_BYTES) throw new EInvoiceRefusal("TOO_LARGE");
  const text = decode(bytes);
  if (/<!(DOCTYPE|ENTITY)/i.test(text)) throw new EInvoiceRefusal("DOCTYPE");
  const { format, root } = rootOf(assertXmlShape(text));
  assertWellFormed(text);
  const walk: Walk = { namespaces: SYNTAX_NAMESPACES[format], count: 0, samples: [] };
  const [node] = children(parse(text), EMPTY_SCOPE, walk);
  // The root is in its own namespace, which rootOf has checked, so it is never the element left out.
  if (!node) throw new EInvoiceRefusal("NOT_WELL_FORMED");
  const content = toTree(node);
  return {
    format,
    root,
    tree: typeof content === "object" && content !== null ? (content as Record<string, unknown>) : {},
    node,
    foreign: { count: walk.count, samples: walk.samples },
  };
}
