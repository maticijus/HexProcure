import { cmp, parse } from "../decimal";
import type { En16931Hit, En16931Rule, Group, Val } from "../model";

// Business rules BR-01 to BR-65 and the two Italian rules BR-B-01 and BR-B-02, artefact 1.3.17.
// The ids, the levels and the sentences come from the rule table and the Lev record `core`; the checks are written here
// from the rule statements and the fields they name. A check returns one hit per place that breaks the rule.

type Syntax = "UBL" | "CII";
type Level = "fatal" | "warning";

interface Meta {
  level: { UBL: Level; CII: Level };
  fields: string[];
  sentence: string;
}

function longerThan(text: string, max: number): boolean {
  let count = 0;
  const characters = text[Symbol.iterator]();
  while (!characters.next().done) if (++count > max) return true;
  return false;
}

const META: Record<string, Meta> = {
  "BR-01": {
    level: { UBL: "fatal", CII: "fatal" },
    fields: ["BT-24"],
    sentence: "The file has no specification identifier (BT-24).",
  },
  "BR-02": {
    level: { UBL: "fatal", CII: "fatal" },
    fields: ["BT-1"],
    sentence: "The file has no invoice number (BT-1).",
  },
  "BR-03": {
    level: { UBL: "fatal", CII: "fatal" },
    fields: ["BT-2"],
    sentence: "The file has no invoice issue date (BT-2).",
  },
  "BR-04": {
    level: { UBL: "fatal", CII: "fatal" },
    fields: ["BT-3"],
    sentence: "The file has no invoice type code (BT-3).",
  },
  "BR-05": {
    level: { UBL: "fatal", CII: "fatal" },
    fields: ["BT-5"],
    sentence: "The file has no invoice currency code (BT-5).",
  },
  "BR-06": {
    level: { UBL: "fatal", CII: "fatal" },
    fields: ["BT-27"],
    sentence: "The file has no seller name (BT-27).",
  },
  "BR-07": {
    level: { UBL: "fatal", CII: "fatal" },
    fields: ["BT-44"],
    sentence: "The file has no buyer name (BT-44).",
  },
  "BR-08": {
    level: { UBL: "fatal", CII: "fatal" },
    fields: ["BG-5"],
    sentence: "The file has no seller postal address (BG-5).",
  },
  "BR-09": {
    level: { UBL: "fatal", CII: "fatal" },
    fields: ["BT-40", "BG-5"],
    sentence:
      "The seller postal address (BG-5) has no seller country code (BT-40).",
  },
  "BR-10": {
    level: { UBL: "fatal", CII: "fatal" },
    fields: ["BG-8"],
    sentence: "The file has no buyer postal address (BG-8).",
  },
  "BR-11": {
    level: { UBL: "fatal", CII: "fatal" },
    fields: ["BT-55"],
    sentence: "The buyer postal address has no buyer country code (BT-55).",
  },
  "BR-12": {
    level: { UBL: "fatal", CII: "fatal" },
    fields: ["BT-106"],
    sentence: "The file has no sum of invoice line net amount (BT-106).",
  },
  "BR-13": {
    level: { UBL: "fatal", CII: "fatal" },
    fields: ["BT-109"],
    sentence: "The file has no invoice total amount without VAT (BT-109).",
  },
  "BR-14": {
    level: { UBL: "fatal", CII: "fatal" },
    fields: ["BT-112"],
    sentence: "The file has no invoice total amount with VAT (BT-112).",
  },
  "BR-15": {
    level: { UBL: "fatal", CII: "fatal" },
    fields: ["BT-115"],
    sentence: "The file has no amount due for payment (BT-115).",
  },
  "BR-16": {
    level: { UBL: "fatal", CII: "fatal" },
    fields: ["BG-25"],
    sentence: "The file has no invoice line (BG-25).",
  },
  "BR-17": {
    level: { UBL: "fatal", CII: "fatal" },
    fields: ["BT-59", "BG-4", "BG-10"],
    sentence:
      "The payee (BG-10) is different from the seller (BG-4), and the file has no payee name (BT-59).",
  },
  "BR-18": {
    level: { UBL: "fatal", CII: "fatal" },
    fields: ["BT-62", "BG-4", "BG-11"],
    sentence:
      "The seller (BG-4) has a seller tax representative party (BG-11), but the file has no seller tax representative name (BT-62).",
  },
  "BR-19": {
    level: { UBL: "fatal", CII: "fatal" },
    fields: ["BG-4", "BG-11", "BG-12"],
    sentence:
      "The seller (BG-4) has a seller tax representative party (BG-11), but the file has no seller tax representative postal address (BG-12).",
  },
  "BR-20": {
    level: { UBL: "fatal", CII: "fatal" },
    fields: ["BT-69", "BG-4", "BG-11", "BG-12"],
    sentence:
      "The seller (BG-4) has a seller tax representative party (BG-11), but its postal address (BG-12) has no tax representative country code (BT-69).",
  },
  "BR-21": {
    level: { UBL: "fatal", CII: "fatal" },
    fields: ["BT-126", "BG-25"],
    sentence:
      "An invoice line (BG-25) has no invoice line identifier (BT-126).",
  },
  "BR-22": {
    level: { UBL: "fatal", CII: "fatal" },
    fields: ["BT-129", "BG-25"],
    sentence: "An invoice line (BG-25) has no invoiced quantity (BT-129).",
  },
  "BR-23": {
    level: { UBL: "fatal", CII: "fatal" },
    fields: ["BT-130", "BG-25"],
    sentence:
      "An invoice line (BG-25) has no invoiced quantity unit of measure code (BT-130).",
  },
  "BR-24": {
    level: { UBL: "fatal", CII: "fatal" },
    fields: ["BT-131", "BG-25"],
    sentence:
      "An invoice line (BG-25) has no invoice line net amount (BT-131).",
  },
  "BR-25": {
    level: { UBL: "fatal", CII: "fatal" },
    fields: ["BT-153", "BG-25"],
    sentence: "An invoice line (BG-25) has no item name (BT-153).",
  },
  "BR-26": {
    level: { UBL: "fatal", CII: "fatal" },
    fields: ["BT-146", "BG-25"],
    sentence: "An invoice line (BG-25) has no item net price (BT-146).",
  },
  "BR-27": {
    level: { UBL: "fatal", CII: "fatal" },
    fields: ["BT-146"],
    sentence: "The item net price (BT-146) is negative.",
  },
  "BR-28": {
    level: { UBL: "fatal", CII: "fatal" },
    fields: ["BT-148"],
    sentence: "The item gross price (BT-148) is negative.",
  },
  "BR-29": {
    level: { UBL: "fatal", CII: "fatal" },
    fields: ["BT-73", "BT-74"],
    sentence:
      "The invoicing period end date (BT-74) is earlier than the invoicing period start date (BT-73).",
  },
  "BR-30": {
    level: { UBL: "fatal", CII: "fatal" },
    fields: ["BT-134", "BT-135"],
    sentence:
      "The invoice line period end date (BT-135) is earlier than the invoice line period start date (BT-134).",
  },
  "BR-31": {
    level: { UBL: "fatal", CII: "fatal" },
    fields: ["BT-92", "BG-20"],
    sentence:
      "A document level allowance (BG-20) has no document level allowance amount (BT-92).",
  },
  "BR-32": {
    level: { UBL: "fatal", CII: "fatal" },
    fields: ["BT-95", "BG-20"],
    sentence:
      "A document level allowance (BG-20) has no document level allowance VAT category code (BT-95).",
  },
  "BR-33": {
    level: { UBL: "fatal", CII: "fatal" },
    fields: ["BT-97", "BT-98", "BG-20"],
    sentence:
      "A document level allowance (BG-20) has neither a document level allowance reason (BT-97) nor a reason code (BT-98).",
  },
  "BR-36": {
    level: { UBL: "fatal", CII: "fatal" },
    fields: ["BT-99", "BG-21"],
    sentence:
      "A document level charge (BG-21) has no document level charge amount (BT-99).",
  },
  "BR-37": {
    level: { UBL: "fatal", CII: "fatal" },
    fields: ["BT-102", "BG-21"],
    sentence:
      "A document level charge (BG-21) has no document level charge VAT category code (BT-102).",
  },
  "BR-38": {
    level: { UBL: "fatal", CII: "fatal" },
    fields: ["BT-104", "BT-105", "BG-21"],
    sentence:
      "A document level charge (BG-21) has neither a document level charge reason (BT-104) nor a reason code (BT-105).",
  },
  "BR-41": {
    level: { UBL: "fatal", CII: "fatal" },
    fields: ["BT-136", "BG-27"],
    sentence:
      "An invoice line allowance (BG-27) has no invoice line allowance amount (BT-136).",
  },
  "BR-42": {
    level: { UBL: "fatal", CII: "fatal" },
    fields: ["BT-139", "BT-140", "BG-27"],
    sentence:
      "An invoice line allowance (BG-27) has neither an invoice line allowance reason (BT-139) nor a reason code (BT-140).",
  },
  "BR-43": {
    level: { UBL: "fatal", CII: "fatal" },
    fields: ["BT-141", "BG-28"],
    sentence:
      "An invoice line charge (BG-28) has no invoice line charge amount (BT-141).",
  },
  "BR-44": {
    level: { UBL: "fatal", CII: "fatal" },
    fields: ["BT-144", "BT-145", "BG-28"],
    sentence:
      "An invoice line charge has neither an invoice line charge reason nor a reason code.",
  },
  "BR-45": {
    level: { UBL: "fatal", CII: "fatal" },
    fields: ["BT-116", "BG-23"],
    sentence:
      "A VAT breakdown (BG-23) has no VAT category taxable amount (BT-116).",
  },
  "BR-46": {
    level: { UBL: "fatal", CII: "fatal" },
    fields: ["BT-117", "BG-23"],
    sentence:
      "A VAT breakdown (BG-23) has no VAT category tax amount (BT-117).",
  },
  "BR-47": {
    level: { UBL: "fatal", CII: "fatal" },
    fields: ["BT-118", "BG-23"],
    sentence: "A VAT breakdown (BG-23) has no VAT category code (BT-118).",
  },
  "BR-48": {
    level: { UBL: "fatal", CII: "fatal" },
    fields: ["BT-119", "BG-23"],
    sentence:
      "A VAT breakdown (BG-23) has no VAT category rate (BT-119), which only an invoice not subject to VAT may leave out.",
  },
  "BR-49": {
    level: { UBL: "fatal", CII: "fatal" },
    fields: ["BT-81", "BG-16"],
    sentence:
      "A payment instruction (BG-16) has no payment means type code (BT-81).",
  },
  "BR-50": {
    level: { UBL: "fatal", CII: "fatal" },
    fields: ["BT-84", "BG-16", "BG-17"],
    sentence:
      "The file has credit transfer information but no payment account identifier (BT-84).",
  },
  "BR-51": {
    level: { UBL: "warning", CII: "fatal" },
    fields: ["BT-87"],
    sentence:
      "The card primary account number shows more than its first 6 and last 4 digits, currently the most that card payment security standards let an invoice show.",
  },
  "BR-52": {
    level: { UBL: "fatal", CII: "fatal" },
    fields: ["BT-122", "BG-24"],
    sentence:
      "An additional supporting document (BG-24) has no supporting document reference (BT-122).",
  },
  "BR-53": {
    level: { UBL: "fatal", CII: "fatal" },
    fields: ["BT-6", "BT-111"],
    sentence:
      "The VAT accounting currency code (BT-6) is present, but the file has no invoice total VAT amount in accounting currency (BT-111).",
  },
  "BR-54": {
    level: { UBL: "fatal", CII: "fatal" },
    fields: ["BT-160", "BT-161", "BG-32"],
    sentence:
      "An item attribute (BG-32) lacks the item attribute name (BT-160), the item attribute value (BT-161) or both.",
  },
  "BR-55": {
    level: { UBL: "fatal", CII: "fatal" },
    fields: ["BT-25", "BG-3"],
    sentence:
      "A preceding invoice reference (BG-3) has no preceding invoice reference (BT-25).",
  },
  "BR-56": {
    level: { UBL: "fatal", CII: "fatal" },
    fields: ["BT-63", "BG-11"],
    sentence:
      "A seller tax representative party (BG-11) has no seller tax representative VAT identifier (BT-63).",
  },
  "BR-57": {
    level: { UBL: "fatal", CII: "fatal" },
    fields: ["BT-80", "BG-15"],
    sentence:
      "A deliver to address (BG-15) has no deliver to country code (BT-80).",
  },
  "BR-61": {
    level: { UBL: "fatal", CII: "fatal" },
    fields: ["BT-81", "BT-84"],
    sentence:
      "The payment means type code (BT-81) is SEPA credit transfer, local credit transfer or non-SEPA international credit transfer, but the payment account identifier (BT-84) is absent.",
  },
  "BR-62": {
    level: { UBL: "fatal", CII: "fatal" },
    fields: ["BT-34"],
    sentence: "The seller electronic address (BT-34) has no scheme identifier.",
  },
  "BR-63": {
    level: { UBL: "fatal", CII: "fatal" },
    fields: ["BT-49"],
    sentence: "The buyer electronic address (BT-49) has no scheme identifier.",
  },
  "BR-64": {
    level: { UBL: "fatal", CII: "fatal" },
    fields: ["BT-157"],
    sentence: "The item standard identifier (BT-157) has no scheme identifier.",
  },
  "BR-65": {
    level: { UBL: "fatal", CII: "fatal" },
    fields: ["BT-158"],
    sentence:
      "The item classification identifier (BT-158) has no scheme identifier.",
  },
  "BR-B-01": {
    level: { UBL: "fatal", CII: "fatal" },
    fields: ["BT-95", "BT-102", "BT-151"],
    sentence:
      "A VAT category code (BT-151, BT-95 or BT-102) is Split payment, but the invoice is not a domestic Italian invoice.",
  },
  "BR-B-02": {
    level: { UBL: "fatal", CII: "fatal" },
    fields: ["BT-95", "BT-102", "BT-118", "BT-151", "BG-20", "BG-21", "BG-25"],
    sentence:
      "An invoice line, document level allowance or charge (BG-25, BG-20, BG-21) has VAT category code Split payment and another has Standard rated (BT-151, BT-95 or BT-102).",
  },
};

type Check = (doc: Group, syntax: Syntax) => En16931Hit[];

const bt = (g: Group, id: string): Val[] => g.bt[id] ?? [];
const bg = (g: Group, id: string): Group[] => g.bg[id] ?? [];

// XML whitespace: blanks are space, tab, carriage return and line feed only.
const blank = (text: string) => /^[ \t\r\n]*$/.test(text);
const normalise = (text: string) =>
  text.replace(/[ \t\r\n]+/g, " ").replace(/^ | $/g, "");
const exists = (values: unknown[]) => values.length > 0;
const filled = (values: Val[]) => values.some((v) => !blank(v.text));
const has = (values: Val[], text: string) =>
  values.some((v) => v.text === text);
const texts = (values: Val[]) => new Set(values.map((v) => v.text));
const shares = (a: Val[], b: Set<string>) => a.some((x) => b.has(x.text));

const lines = (doc: Group) => bg(doc, "BG-25");
const inLines = (id: string) => (doc: Group) =>
  lines(doc).flatMap((line) => bg(line, id));
const root = (id: string) => (doc: Group) => bg(doc, id);
const hitOf = (group: Group): En16931Hit =>
  group.line === undefined ? {} : { line: group.line };

/** One hit for each selected group that fails the test. */
const each =
  (
    select: (doc: Group) => Group[],
    ok: (group: Group, syntax: Syntax) => boolean,
  ): Check =>
  (doc, syntax) =>
    select(doc)
      .filter((group) => !ok(group, syntax))
      .map(hitOf);

/** One hit for the document when the test fails. */
const once =
  (ok: (doc: Group, syntax: Syntax) => boolean): Check =>
  (doc, syntax) =>
    ok(doc, syntax) ? [] : [{}];

// A value that is not a number cannot be called negative: the rules on amounts leave it to the decimal rules.
const negative = (values: Val[]) =>
  values.some((v) => {
    const n = parse(v.text.trim());
    return n !== null && cmp(n, { n: BigInt(0), s: 0 }) < 0;
  });

const ISO_DATE = /^(-?\d{4,}-\d{2}-\d{2})(?:Z|[+-]\d{2}:\d{2})?$/;
/** True when both dates are given and the end is earlier than the start. A UBL date is read as a date, a CII date as the
 *  text of format 102; anything else is not a date this check can compare. */
function endsBefore(start: Val[], end: Val[], syntax: Syntax): boolean {
  if (start.length === 0 || end.length === 0) return false;
  if (syntax === "UBL") {
    const s = ISO_DATE.exec(start[0].text.trim())?.[1];
    const e = ISO_DATE.exec(end[0].text.trim())?.[1];
    return s !== undefined && e !== undefined && e < s;
  }
  // Fires unless some end is on or after some start, which is the latest end against the earliest start.
  const texts102 = (values: Val[]) =>
    values.filter((v) => v.attrs.format === "102").map((v) => v.text);
  const s = texts102(start);
  const e = texts102(end);
  if (s.length === 0 || e.length === 0) return true;
  const earliest = s.reduce((a, b) => (b < a ? b : a));
  const latest = e.reduce((a, b) => (b > a ? b : a));
  return latest < earliest;
}

const periodOrder =
  (startId: string, endId: string) => (group: Group, syntax: Syntax) =>
    !endsBefore(bt(group, startId), bt(group, endId), syntax);

/** Every tax category of the document, of any scheme or type code (the helper group of the model). Line allowances
 *  and charges (BG-27, BG-28) count unless left out. */
function categories(doc: Group, lineAllowances = true): Group[] {
  const own = [
    ...bg(doc, "BG-20"),
    ...bg(doc, "BG-21"),
    ...bg(doc, "BG-23"),
  ].flatMap((g) => bg(g, "TAX-CATEGORY"));
  const inLine = lines(doc).flatMap((line) => [
    ...bg(line, "TAX-CATEGORY"),
    ...(lineAllowances
      ? [...bg(line, "BG-27"), ...bg(line, "BG-28")].flatMap((g) =>
          bg(g, "TAX-CATEGORY"),
        )
      : []),
  ]);
  return [...own, ...inLine];
}
const categoryCodes = (doc: Group, lineAllowances = true) =>
  categories(doc, lineAllowances).flatMap((c) => bt(c, "CODE"));

/** The country codes the Italian rule looks at: every `IdentificationCode` of UBL, every `CountryID` of CII. */
function countryCodes(doc: Group, syntax: Syntax): Val[] {
  const parties = [
    ...bg(doc, "BG-4").flatMap((p) =>
      bg(p, "BG-5").flatMap((a) => bt(a, "BT-40")),
    ),
    ...bg(doc, "BG-7").flatMap((p) =>
      bg(p, "BG-8").flatMap((a) => bt(a, "BT-55")),
    ),
    ...bg(doc, "BG-11").flatMap((p) =>
      bg(p, "BG-12").flatMap((a) => bt(a, "BT-69")),
    ),
    ...bg(doc, "BG-13").flatMap((d) =>
      bg(d, "BG-15").flatMap((a) => bt(a, "BT-80")),
    ),
  ];
  return syntax === "UBL"
    ? [...parties, ...lines(doc).flatMap((line) => bt(line, "BT-159"))]
    : parties;
}

const isCreditTransfer = (g: Group, exact: boolean) =>
  bt(g, "BT-81").some((v) =>
    ["30", "58"].includes(exact ? v.text : normalise(v.text)),
  );

const CHECKS: Record<string, Check> = {
  "BR-01": once((d) => filled(bt(d, "BT-24"))),
  "BR-02": once((d) => filled(bt(d, "BT-1"))),
  "BR-03": once((d, s) =>
    filled(
      s === "UBL"
        ? bt(d, "BT-2")
        : bt(d, "BT-2").filter((v) => v.attrs.format === "102"),
    ),
  ),
  "BR-04": once((d) => filled(bt(d, "BT-3"))),
  "BR-05": once((d) => filled(bt(d, "BT-5"))),
  "BR-06": once((d) => bg(d, "BG-4").some((p) => filled(bt(p, "BT-27")))),
  "BR-07": once((d) => bg(d, "BG-7").some((p) => filled(bt(p, "BT-44")))),
  "BR-08": once((d) => bg(d, "BG-4").some((p) => exists(bg(p, "BG-5")))),
  // UBL looks at each seller address; CII looks for a seller country from the document.
  "BR-09": (d, s) =>
    s === "UBL"
      ? each(
          (x) => bg(x, "BG-4").flatMap((p) => bg(p, "BG-5")),
          (a) => filled(bt(a, "BT-40")),
        )(d, s)
      : once((x) =>
          bg(x, "BG-4").some((p) =>
            bg(p, "BG-5").some((a) => filled(bt(a, "BT-40"))),
          ),
        )(d, s),
  "BR-10": once((d) => bg(d, "BG-7").some((p) => exists(bg(p, "BG-8")))),
  "BR-11": (d, s) =>
    s === "UBL"
      ? each(
          (x) => bg(x, "BG-7").flatMap((p) => bg(p, "BG-8")),
          (a) => filled(bt(a, "BT-55")),
        )(d, s)
      : once((x) =>
          bg(x, "BG-7").some((p) =>
            bg(p, "BG-8").some((a) => filled(bt(a, "BT-55"))),
          ),
        )(d, s),
  "BR-12": once((d) => exists(bt(d, "BT-106"))),
  "BR-13": once((d) => exists(bt(d, "BT-109"))),
  "BR-14": once((d) => exists(bt(d, "BT-112"))),
  "BR-15": once((d) => exists(bt(d, "BT-115"))),
  "BR-16": once((d) => lines(d).length > 0),
  // Reports a payee group with no payee name, or with a name or identifier equal to that of the seller: the rule file
  // expects the group only for another party. UBL compares the name and the identifier, CII also the legal
  // registration identifiers.
  "BR-17": (d, s) => {
    const sellers = bg(d, "BG-4");
    const seller = new Map(
      ["BT-27", "BT-28", "BT-29", "BT-30"].map((id) => [
        id,
        texts(sellers.flatMap((x) => bt(x, id))),
      ]),
    );
    return each(root("BG-10"), (payee) => {
      const same = (own: string, sellerId: string) =>
        shares(bt(payee, own), seller.get(sellerId) ?? new Set());
      if (!exists(bt(payee, "BT-59"))) return false;
      if (s === "UBL")
        return !same("BT-59", "BT-28") && !same("BT-60", "BT-29");
      return (
        !same("BT-59", "BT-27") &&
        !same("BT-60", "BT-29") &&
        !same("BT-61", "BT-30")
      );
    })(d, s);
  },
  "BR-18": each(root("BG-11"), (g) => filled(bt(g, "BT-62"))),
  "BR-19": each(root("BG-11"), (g) => exists(bg(g, "BG-12"))),
  "BR-20": (d, s) =>
    s === "UBL"
      ? each(
          (x) => bg(x, "BG-11").flatMap((g) => bg(g, "BG-12")),
          (a) => filled(bt(a, "BT-69")),
        )(d, s)
      : each(root("BG-11"), (g) =>
          bg(g, "BG-12").some((a) => filled(bt(a, "BT-69"))),
        )(d, s),
  "BR-21": each(lines, (g) => filled(bt(g, "BT-126"))),
  "BR-22": each(lines, (g) => exists(bt(g, "BT-129"))),
  "BR-23": each(lines, (g) => exists(bt(g, "BT-130"))),
  "BR-24": each(lines, (g) => exists(bt(g, "BT-131"))),
  "BR-25": each(lines, (g) => filled(bt(g, "BT-153"))),
  "BR-26": each(lines, (g) => exists(bt(g, "BT-146"))),
  "BR-27": each(lines, (g) => !negative(bt(g, "BT-146"))),
  "BR-28": each(lines, (g) => !negative(bt(g, "BT-148"))),
  "BR-29": each(root("BG-14"), periodOrder("BT-73", "BT-74")),
  "BR-30": each(inLines("BG-26"), periodOrder("BT-134", "BT-135")),
  "BR-31": each(root("BG-20"), (g) => exists(bt(g, "BT-92"))),
  "BR-32": each(root("BG-20"), (g) => exists(bt(g, "BT-95"))),
  "BR-33": each(
    root("BG-20"),
    (g) => exists(bt(g, "BT-97")) || exists(bt(g, "BT-98")),
  ),
  "BR-36": each(root("BG-21"), (g) => exists(bt(g, "BT-99"))),
  "BR-37": each(root("BG-21"), (g) => exists(bt(g, "BT-102"))),
  "BR-38": each(
    root("BG-21"),
    (g) => exists(bt(g, "BT-104")) || exists(bt(g, "BT-105")),
  ),
  "BR-41": each(inLines("BG-27"), (g) => exists(bt(g, "BT-136"))),
  "BR-42": each(
    inLines("BG-27"),
    (g) => exists(bt(g, "BT-139")) || exists(bt(g, "BT-140")),
  ),
  "BR-43": each(inLines("BG-28"), (g) => exists(bt(g, "BT-141"))),
  "BR-44": each(
    inLines("BG-28"),
    (g) => exists(bt(g, "BT-144")) || exists(bt(g, "BT-145")),
  ),
  "BR-45": each(root("BG-23"), (g) => exists(bt(g, "BT-116"))),
  "BR-46": each(root("BG-23"), (g) => exists(bt(g, "BT-117"))),
  "BR-47": each(root("BG-23"), (g) => exists(bt(g, "BT-118"))),
  // The rate may be left out only when the category code is "not subject to VAT" (O).
  "BR-48": each(
    root("BG-23"),
    (g, s) =>
      exists(bt(g, "BT-119")) ||
      bt(g, "BT-118").some(
        (v) => (s === "UBL" ? normalise(v.text) : v.text) === "O",
      ),
  ),
  "BR-49": each(root("BG-16"), (g) => exists(bt(g, "BT-81"))),
  "BR-50": each(
    (d) =>
      bg(d, "BG-16")
        .filter((g) => isCreditTransfer(g, true))
        .flatMap((g) => bg(g, "BG-17")),
    (account) => filled(bt(account, "BT-84")),
  ),
  // Length is counted in characters (code points) of the text with its whitespace collapsed.
  "BR-51": (d) =>
    bg(d, "BG-16")
      .flatMap((g) => bt(g, "BT-87"))
      .filter((v) => longerThan(normalise(v.text), 10))
      .map(() => ({})),
  "BR-52": each(
    (d) => [...bg(d, "BG-24"), ...inLines("BG-24")(d)],
    (g) => filled(bt(g, "BT-122")),
  ),
  // UBL asks for the tax currency total only; CII also needs the two currencies to differ.
  "BR-53": once((d, s) => {
    if (!exists(bt(d, "BT-6"))) return true;
    if (!exists(bt(d, "BT-111"))) return false;
    return s === "UBL" || !shares(bt(d, "BT-6"), texts(bt(d, "BT-5")));
  }),
  "BR-54": each(
    inLines("BG-32"),
    (g) => exists(bt(g, "BT-160")) && exists(bt(g, "BT-161")),
  ),
  "BR-55": each(root("BG-3"), (g, s) =>
    s === "UBL" ? exists(bt(g, "BT-25")) : filled(bt(g, "BT-25")),
  ),
  "BR-56": each(root("BG-11"), (g, s) =>
    s === "UBL" ? exists(bt(g, "BT-63")) : filled(bt(g, "BT-63")),
  ),
  "BR-57": each(
    (d) => bg(d, "BG-13").flatMap((g) => bg(g, "BG-15")),
    (g, s) => (s === "UBL" ? exists(bt(g, "BT-80")) : filled(bt(g, "BT-80"))),
  ),
  "BR-61": (d, s) =>
    s === "UBL"
      ? each(
          (x) => bg(x, "BG-16").filter((g) => isCreditTransfer(g, false)),
          (g) => bg(g, "BG-17").some((a) => exists(bt(a, "BT-84"))),
        )(d, s)
      : each(
          (x) =>
            bg(x, "BG-16")
              .filter((g) => isCreditTransfer(g, true))
              .flatMap((g) => bg(g, "BG-17")),
          (a) => exists(bt(a, "BT-84")),
        )(d, s),
  "BR-62": each(root("BG-4"), (g, s) => schemeOk(bt(g, "BT-34"), s)),
  "BR-63": each(root("BG-7"), (g, s) => schemeOk(bt(g, "BT-49"), s)),
  "BR-64": each(lines, (g, s) => schemeOk(bt(g, "BT-157"), s)),
  "BR-65": each(lines, (g, s) =>
    bt(g, "BT-158").every((v) =>
      s === "UBL" ? v.attrs.listID !== undefined : !blank(v.attrs.listID ?? ""),
    ),
  ),
  "BR-B-01": once(
    (d, s) =>
      !has(categoryCodes(d), "B") ||
      countryCodes(d, s).every((v) => v.text === "IT"),
  ),
  // UBL looks at the breakdown, the document allowances and charges and the line items; CII at every category code.
  "BR-B-02": once((d, s) => {
    const codes = categoryCodes(d, s === "CII");
    return !(has(codes, "B") && has(codes, "S"));
  }),
};

/** UBL: every identifier carries its scheme. CII: the first identifier does (the artefact looks at the first one only). */
function schemeOk(values: Val[], syntax: Syntax): boolean {
  if (syntax === "UBL")
    return values.every((v) => v.attrs.schemeID !== undefined);
  return values.length === 0 || !blank(values[0].attrs.schemeID ?? "");
}

export const CORE_RULES: En16931Rule[] = Object.entries(META).map(
  ([id, meta]) => {
    const check = CHECKS[id];
    if (!check) throw new Error(`core rule ${id} has no check`);
    return {
      id,
      level: meta.level,
      sentence: meta.sentence,
      fields: meta.fields,
      check,
    };
  },
);
