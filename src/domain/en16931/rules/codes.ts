import {
  CURRENCIES,
  MIME_CODES,
  TAX_CATEGORY_CODES,
  VAT_DATE_CODES,
} from "../codelists/lists";
import type { En16931Hit, En16931Rule, Group } from "../model";

type Syntax = "UBL" | "CII";

/** The group and every group below it, in document order, each with the key of the group that holds it. */
function* groups(group: Group, key = "ROOT"): Generator<[string, Group]> {
  yield [key, group];
  for (const [childKey, list] of Object.entries(group.bg))
    for (const child of list) yield* groups(child, childKey);
}

/** A hit for each value of the fields that is not in the set. An empty text is left to the rules that need the field. */
function outside(
  doc: Group,
  fields: string[],
  allowed: ReadonlySet<string>,
): En16931Hit[] {
  const hits: En16931Hit[] = [];
  for (const [, group] of groups(doc)) {
    for (const id of fields) {
      for (const val of group.bt[id] ?? [])
        if (val.text !== "" && !allowed.has(val.text))
          hits.push({ line: group.line });
    }
  }
  return hits;
}

/** A hit for each tax category code that is not a known code, among the categories of the groups with the named keys. */
function categories(doc: Group, holders: ReadonlySet<string>): En16931Hit[] {
  const hits: En16931Hit[] = [];
  for (const [key, group] of groups(doc)) {
    if (!holders.has(key)) continue;
    for (const category of group.bg["TAX-CATEGORY"] ?? []) {
      for (const val of category.bt["CODE"] ?? [])
        if (val.text !== "" && !TAX_CATEGORY_CODES.has(val.text))
          hits.push({ line: category.line ?? group.line });
    }
  }
  return hits;
}

/** A hit for each value that carries the attribute with a value outside the set. */
function attribute(
  doc: Group,
  attr: string,
  allowed: ReadonlySet<string>,
  only?: ReadonlySet<string>,
): En16931Hit[] {
  const hits: En16931Hit[] = [];
  for (const [, group] of groups(doc)) {
    for (const [id, list] of Object.entries(group.bt)) {
      if (only !== undefined && !only.has(id)) continue;
      for (const val of list)
        if (val.attrs[attr] !== undefined && !allowed.has(val.attrs[attr]))
          hits.push({ line: group.line });
    }
  }
  return hits;
}

const rule = (
  id: string,
  sentence: string,
  fields: string[],
  check: (doc: Group, syntax: Syntax) => En16931Hit[],
): En16931Rule => ({
  id,
  level: { UBL: "fatal", CII: "fatal" },
  sentence,
  fields,
  check,
});

// Which groups hold the categories each rule reads: UBL TaxCategory (BR-CL-17) or ClassifiedTaxCategory (BR-CL-18); CII
// CategoryTradeTax (BR-CL-17) or ApplicableTradeTax, the breakdown and the line (BR-CL-18).
const UBL_17 = new Set(["BG-20", "BG-21", "BG-23", "BG-27", "BG-28"]);
const UBL_18 = new Set(["BG-25"]);
const CII_17 = new Set(["BG-20", "BG-21", "BG-27", "BG-28"]);
const CII_18 = new Set(["BG-23", "BG-25"]);
// The CII amounts the currency rule reads are the tax totals only; in UBL it is every amount.
const CII_TAX_TOTALS = new Set(["BT-110-1"]);

export const CODE_RULES: En16931Rule[] = [
  rule(
    "BR-CL-03",
    "A currency code (currencyID) in the file is not in ISO code list 4217 alpha-3.",
    ["BT-110-1"],
    (doc, syntax) =>
      attribute(
        doc,
        "currencyID",
        CURRENCIES,
        syntax === "CII" ? CII_TAX_TOTALS : undefined,
      ),
  ),
  rule(
    "BR-CL-04",
    "The invoice currency code is not in ISO code list 4217 alpha-3.",
    ["BT-5"],
    (doc) => outside(doc, ["BT-5"], CURRENCIES),
  ),
  rule(
    "BR-CL-05",
    "The tax currency code is not in ISO code list 4217 alpha-3.",
    ["BT-6"],
    (doc) => outside(doc, ["BT-6"], CURRENCIES),
  ),
  rule(
    "BR-CL-06",
    "The value added tax point date code is not in the restriction of UNTDID 2005 (UBL) or UNTDID 2475 (CII) that the rule allows.",
    ["BT-8"],
    (doc, syntax) => outside(doc, ["BT-8"], VAT_DATE_CODES[syntax]),
  ),
  rule(
    "BR-CL-17",
    "A tax category code is not in the UNCL 5305 code list.",
    ["TAX-CATEGORY"],
    (doc, syntax) => categories(doc, syntax === "UBL" ? UBL_17 : CII_17),
  ),
  rule(
    "BR-CL-18",
    "A tax category code is not in the UNCL 5305 code list.",
    ["TAX-CATEGORY"],
    (doc, syntax) => categories(doc, syntax === "UBL" ? UBL_18 : CII_18),
  ),
  rule(
    "BR-CL-24",
    "A mime code in an attribute does not use MIMEMediaType.",
    ["BT-125"],
    (doc) => attribute(doc, "mimeCode", MIME_CODES),
  ),
];
