import type { EInvoiceSource } from "../einvoice";

/** An element of the document. `name` is a canonical prefix and the local name (`cbc:ID`, `ram:Name`),
 *  resolved from the namespace of the element, whatever prefix the file uses. */
export interface XmlNode {
  name: string;
  /** Only the attributes of the allowlist: currencyID, unitCode, format, schemeID, listID, mimeCode. */
  attrs: Record<string, string>;
  text: string;
  children: XmlNode[];
}

/** What the reader returns: the source of the mapper, the node tree and the count of elements it left out. */
export type EInvoiceDocument = EInvoiceSource & {
  node: XmlNode;
  /** Elements in a namespace outside the set of the syntax, left out with everything below them. */
  foreign: { count: number; samples: string[] };
};

export interface Val {
  text: string;
  attrs: Record<string, string>;
}

/** A group of the model. Keys are such as "BT-131" and "BG-25", plus the helper keys of the syntax: the group
 *  "TAX-CATEGORY" (every tax category, of any scheme or type code, with the fields "CODE", "RATE", "SCHEME",
 *  "EXEMPTION-REASON" and "EXEMPTION-REASON-CODE") and, in
 *  UBL, "TAX-TOTAL" (every TaxTotal, with "AMOUNT" and the groups "TAX-SUBTOTAL" with "AMOUNT"). `line` is the 1-based
 *  number of the invoice line (BG-25) that holds the group, or the group itself; it is absent outside a line. */
export interface Group {
  bt: Record<string, Val[]>;
  bg: Record<string, Group[]>;
  line?: number;
}

/** One row of a binding table. `group` is the id of the group that holds the row, or "ROOT". A row whose id other
 *  rows name as their group makes groups; every other row makes fields.
 *  `path` is steps of canonical names relative to that group's element, joined by "/"; the step "." is that element
 *  itself. A step may end in one
 *  predicate: `[child/path=a|b]`, `[child/path!=a]`, `[@attr=a]` or `[child/@attr=$BT-5]`, where `$BT-5` is the text
 *  of that field at the root. `attr` makes the row read that attribute of the element instead of its text. */
export interface BindingRow {
  id: string;
  group: string;
  path: string;
  attr?: string;
}

export interface En16931Hit {
  line?: number;
}

export interface En16931Rule {
  id: string;
  level: { UBL: "fatal" | "warning"; CII: "fatal" | "warning" };
  sentence: string;
  fields: string[];
  /** An empty array means the rule holds. */
  check(doc: Group, syntax: "UBL" | "CII"): En16931Hit[];
}
