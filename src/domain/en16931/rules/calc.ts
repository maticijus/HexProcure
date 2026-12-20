import {
  type Decimal,
  abs,
  add,
  cmp,
  fractionDigits,
  mul,
  parse,
  roundHalfUp,
  sub,
} from "../decimal";
import type { En16931Hit, En16931Rule, Group, Val } from "../model";

// Batch calc: the BR-CO rules other than BR-CO-09 and the BR-DEC rules. Every amount goes through decimal.ts.
// A value that decimal.ts cannot parse makes the rule that reads it fail: the field is not usable.
const SENTENCE: Record<string, string> = {
  "BR-CO-03":
    "The invoice has both a VAT point date (BT-7) and a VAT point date code (BT-8).",
  "BR-CO-04":
    "An invoice line (BG-25) has no invoiced item VAT category code (BT-151).",
  "BR-CO-05":
    "In a document level allowance, the reason code (BT-98) and the reason (BT-97) do not indicate the same type of allowance.",
  "BR-CO-06":
    "In a document level charge, the reason code (BT-105) and the reason (BT-104) do not indicate the same type of charge.",
  "BR-CO-07":
    "In an invoice line allowance, the reason code (BT-140) and the reason (BT-139) do not indicate the same type of allowance reason.",
  "BR-CO-08":
    "In an invoice line charge, the reason code (BT-145) and the reason (BT-144) do not indicate the same type of charge reason.",
  "BR-CO-10":
    "The sum of line net amounts (BT-106) is not the sum of the invoice line net amounts (BT-131).",
  "BR-CO-11":
    "The sum of document level allowances (BT-107) is not the sum of the document level allowance amounts (BT-92).",
  "BR-CO-12":
    "The sum of document level charges (BT-108) is not the sum of the document level charge amounts (BT-99).",
  "BR-CO-13":
    "The total without VAT (BT-109) is not the sum of the invoice line net amounts (BT-131) minus the document level allowances (BT-107) plus the document level charges (BT-108).",
  "BR-CO-14":
    "The VAT total (BT-110) is not the sum of the VAT category tax amounts (BT-117).",
  "BR-CO-15":
    "The total with VAT (BT-112) is not the total without VAT (BT-109) plus the VAT total (BT-110).",
  "BR-CO-16":
    "The amount due for payment (BT-115) is not the total with VAT (BT-112) minus the paid amount (BT-113) plus the rounding amount (BT-114).",
  "BR-CO-17":
    "A VAT category tax amount (BT-117) is not the VAT category taxable amount (BT-116) times the VAT category rate (BT-119) divided by 100, rounded to two decimals.",
  "BR-CO-18": "The invoice has no VAT breakdown group (BG-23).",
  "BR-CO-19":
    "The invoicing period (BG-14) is used but has neither a start date (BT-73) nor an end date (BT-74).",
  "BR-CO-20":
    "An invoice line period (BG-26) is used but has neither a start date (BT-134) nor an end date (BT-135).",
  "BR-CO-21":
    "A document level allowance (BG-20) has neither an allowance reason (BT-97) nor an allowance reason code (BT-98).",
  "BR-CO-22":
    "A document level charge (BG-21) has neither a charge reason (BT-104) nor a charge reason code (BT-105).",
  "BR-CO-23":
    "An invoice line allowance (BG-27) has neither an allowance reason (BT-139) nor an allowance reason code (BT-140).",
  "BR-CO-24":
    "An invoice line charge (BG-28) has neither a charge reason (BT-144) nor a charge reason code (BT-145).",
  "BR-CO-26":
    "None of the seller identifier (BT-29), the seller legal registration identifier (BT-30) and the seller VAT identifier (BT-31) is present.",
  "BR-DEC-01":
    "A document level allowance amount (BT-92) has more than 2 decimals.",
  "BR-DEC-02":
    "A document level allowance base amount (BT-93) has more than 2 decimals.",
  "BR-DEC-05":
    "A document level charge amount (BT-99) has more than 2 decimals.",
  "BR-DEC-06":
    "A document level charge base amount (BT-100) has more than 2 decimals.",
  "BR-DEC-09": "The sum of line net amounts (BT-106) has more than 2 decimals.",
  "BR-DEC-10":
    "The sum of document level allowances (BT-107) has more than 2 decimals.",
  "BR-DEC-11":
    "The sum of document level charges (BT-108) has more than 2 decimals.",
  "BR-DEC-12": "The total without VAT (BT-109) has more than 2 decimals.",
  "BR-DEC-13": "The VAT total (BT-110) has more than 2 decimals.",
  "BR-DEC-14": "The total with VAT (BT-112) has more than 2 decimals.",
  "BR-DEC-15":
    "The VAT total in accounting currency (BT-111) has more than 2 decimals.",
  "BR-DEC-16": "The paid amount (BT-113) has more than 2 decimals.",
  "BR-DEC-17": "The rounding amount (BT-114) has more than 2 decimals.",
  "BR-DEC-18": "The amount due for payment (BT-115) has more than 2 decimals.",
  "BR-DEC-19":
    "A VAT category taxable amount (BT-116) has more than 2 decimals.",
  "BR-DEC-20": "A VAT category tax amount (BT-117) has more than 2 decimals.",
  "BR-DEC-23": "An invoice line net amount (BT-131) has more than 2 decimals.",
  "BR-DEC-24":
    "An invoice line allowance amount (BT-136) has more than 2 decimals.",
  "BR-DEC-25":
    "An invoice line allowance base amount (BT-137) has more than 2 decimals.",
  "BR-DEC-27":
    "An invoice line charge amount (BT-141) has more than 2 decimals.",
  "BR-DEC-28":
    "An invoice line charge base amount (BT-142) has more than 2 decimals.",
};

type Syntax = "UBL" | "CII";
type Check = (doc: Group, syntax: Syntax) => En16931Hit[];

const ZERO = parse("0") as Decimal;
const HUNDRED = parse("100") as Decimal;
const NOT_NUMBER = Symbol("not a number");
type Num = Decimal | typeof NOT_NUMBER | undefined;

const vals = (g: Group, id: string): Val[] => g.bt[id] ?? [];
const has = (g: Group, id: string): boolean => vals(g, id).length > 0;
const groups = (g: Group, id: string): Group[] => g.bg[id] ?? [];
/** The first value of a field: undefined when absent, NOT_NUMBER when the text is no decimal. */
const num = (g: Group, id: string): Num => {
  const v = vals(g, id)[0];
  if (v === undefined) return undefined;
  return parse(v.text.trim()) ?? NOT_NUMBER;
};
const usable = (n: Num): n is Decimal => n !== undefined && n !== NOT_NUMBER;
const round2 = (d: Decimal): Decimal => roundHalfUp(d, 2);
const eq = (a: Decimal, b: Decimal): boolean => cmp(a, b) === 0;
const hit = (line?: number): En16931Hit[] => [
  line === undefined ? {} : { line },
];
const NONE: En16931Hit[] = [];

/** The sum of the first value of a field over groups; null when one of them is not a decimal. */
function sumOf(list: Group[], id: string): Decimal | null {
  let total = ZERO;
  for (const g of list) {
    const n = num(g, id);
    if (n === NOT_NUMBER) return null;
    if (n !== undefined) total = add(total, n);
  }
  return total;
}

// The fields of the document totals. The context of the sum rules is the totals element: it exists when one of them does.
const TOTALS = [
  "BT-106",
  "BT-107",
  "BT-108",
  "BT-109",
  "BT-112",
  "BT-113",
  "BT-114",
  "BT-115",
];
const hasTotals = (doc: Group, syntax: Syntax): boolean =>
  TOTALS.some((id) => has(doc, id)) ||
  (syntax === "CII" && (has(doc, "BT-110") || has(doc, "BT-111")));

/** A rule that runs only where the totals exist. */
const onTotals =
  (check: (doc: Group, syntax: Syntax) => boolean): Check =>
  (doc, syntax) =>
    hasTotals(doc, syntax) && !check(doc, syntax) ? hit() : NONE;

/** An optional amount: absent is 0, a value that is no decimal is null. */
const optional = (doc: Group, id: string): Decimal | null => {
  const n = num(doc, id);
  return n === undefined ? ZERO : usable(n) ? n : null;
};

// BR-CO-10 to BR-CO-12: a total is the sum of its parts, rounded to two decimals.
const co10: Check = onTotals((doc) => {
  const total = num(doc, "BT-106");
  const sum = sumOf(groups(doc, "BG-25"), "BT-131");
  return usable(total) && sum !== null && eq(total, round2(sum));
});

function allowanceTotal(total: string, group: string, part: string): Check {
  return onTotals((doc) => {
    const list = groups(doc, group);
    const t = num(doc, total);
    if (t === undefined) return list.length === 0;
    const sum = sumOf(list, part);
    return usable(t) && sum !== null && eq(t, round2(sum));
  });
}

// BR-CO-13: both syntaxes compute with the sum of line net amounts of the document (BT-106), as the official cases do.
const co13: Check = onTotals((doc) => {
  const lines = num(doc, "BT-106");
  const without = num(doc, "BT-109");
  const allowance = optional(doc, "BT-107");
  const charge = optional(doc, "BT-108");
  if (
    !usable(lines) ||
    !usable(without) ||
    allowance === null ||
    charge === null
  )
    return false;
  return eq(without, round2(add(sub(lines, allowance), charge)));
});

// BR-CO-14: the VAT total is the sum of the VAT category tax amounts.
const co14: Check = (doc, syntax) => {
  const sum = (list: Group[]) =>
    sumOf(list, syntax === "UBL" ? "AMOUNT" : "BT-117");
  if (syntax === "CII") {
    const total = num(doc, "BT-110");
    if (total === undefined) return NONE;
    const parts = sum(groups(doc, "BG-23"));
    return usable(total) && parts !== null && eq(total, round2(parts))
      ? NONE
      : hit();
  }
  const out: En16931Hit[] = [];
  for (const total of groups(doc, "TAX-TOTAL")) {
    const subtotals = groups(total, "TAX-SUBTOTAL");
    if (subtotals.length === 0) continue;
    const t = num(total, "AMOUNT");
    const parts = sum(subtotals);
    if (!(usable(t) && parts !== null && eq(t, round2(parts)))) out.push({});
  }
  return out;
};

// BR-CO-15: the total with VAT is the total without VAT plus the VAT total, in the document currency.
const co15: Check = (doc, syntax) => {
  if (!has(doc, "BT-5")) return NONE;
  const totals = vals(doc, "BT-110");
  const withVat = num(doc, "BT-112");
  const without = num(doc, "BT-109");
  const vat = totals.length === 1 ? parse(totals[0].text.trim()) : null;
  const sums =
    usable(withVat) &&
    usable(without) &&
    vat !== null &&
    eq(withVat, round2(add(without, vat)));
  const same =
    syntax === "CII" &&
    usable(withVat) &&
    usable(without) &&
    eq(withVat, without);
  return sums || same ? NONE : hit();
};

// BR-CO-16: the amount due is the total with VAT minus the paid amount plus the rounding amount.
const co16: Check = onTotals((doc, syntax) => {
  const due = num(doc, "BT-115");
  const withVat = num(doc, "BT-112");
  const paid = optional(doc, "BT-113");
  const rounding = optional(doc, "BT-114");
  if (!usable(due) || !usable(withVat) || paid === null || rounding === null)
    return false;
  if (syntax === "CII") return eq(due, add(sub(withVat, paid), rounding));
  const expected = round2(sub(withVat, paid));
  return has(doc, "BT-114")
    ? eq(round2(sub(due, rounding)), expected)
    : eq(due, expected);
});

// BR-CO-17: the VAT category tax amount is the taxable amount times the rate over 100, with a slack of under 1 in UBL
// and up to 1 in CII, the way the official files read.
const co17: Check = (doc, syntax) => {
  const out: En16931Hit[] = [];
  for (const g of groups(doc, "BG-23")) {
    const rate = num(g, "BT-119");
    const tax = num(g, "BT-117");
    const base = num(g, "BT-116");
    let ok: boolean;
    if (rate === undefined)
      ok = usable(tax) && roundHalfUp(tax, 0).n === ZERO.n;
    else if (!usable(rate) || !usable(tax)) ok = false;
    else if (roundHalfUp(rate, 0).n === ZERO.n)
      ok = roundHalfUp(tax, 0).n === ZERO.n;
    else if (!usable(base)) ok = false;
    else {
      const product = roundHalfUp(mul(abs(base), rate), 0);
      const expected: Decimal = { n: product.n, s: 2 };
      const tolerance = parse("1") as Decimal;
      const t = abs(tax);
      const below =
        syntax === "UBL"
          ? cmp(sub(t, tolerance), expected) < 0
          : cmp(sub(t, tolerance), expected) <= 0;
      const above =
        syntax === "UBL"
          ? cmp(add(t, tolerance), expected) > 0
          : cmp(add(t, tolerance), expected) >= 0;
      ok = below && above;
    }
    if (!ok) out.push({});
  }
  return out;
};

// BR-CO-03: a tax point date and a tax point date code exclude each other. In CII the rule has its context in the VAT breakdown.
const co03: Check = (doc, syntax) => {
  if (syntax === "CII" && groups(doc, "BG-23").length === 0) return NONE;
  return has(doc, "BT-7") && has(doc, "BT-8") ? hit() : NONE;
};

// BR-CO-04: each invoice line has an invoiced item VAT category code.
const co04: Check = (doc) =>
  groups(doc, "BG-25").flatMap((line) =>
    has(line, "BT-151") ? NONE : hit(line.line),
  );

// BR-CO-18: at least one VAT breakdown. In CII the official file asks it per invoice line; with no line it is asked once.
const co18: Check = (doc, syntax) => {
  if (groups(doc, "BG-23").length > 0) return NONE;
  const lines = groups(doc, "BG-25");
  return syntax === "CII" && lines.length > 0
    ? lines.flatMap((line) => hit(line.line))
    : hit();
};

// BR-CO-19 and BR-CO-20: a period that is used has a start date or an end date. In UBL a document period that holds
// only a description code (BT-8) passes, as the official case does; the CII file has no such exception.
const period =
  (groupId: string, start: string, end: string, codeOnly: boolean): Check =>
  (doc, syntax) =>
    groups(doc, groupId).flatMap((g) =>
      has(g, start) ||
      has(g, end) ||
      (codeOnly && syntax === "UBL" && has(doc, "BT-8"))
        ? NONE
        : hit(g.line),
    );
const co19 = period("BG-14", "BT-73", "BT-74", true);
const co20: Check = (doc, syntax) =>
  groups(doc, "BG-25").flatMap((line) =>
    period("BG-26", "BT-134", "BT-135", false)(line, syntax),
  );

// BR-CO-21 to BR-CO-24: an allowance or a charge has a reason or a reason code.
const reasoned =
  (group: string, reason: string, code: string, inLine: boolean): Check =>
  (doc) => {
    const lists = inLine
      ? groups(doc, "BG-25").flatMap((line) => groups(line, group))
      : groups(doc, group);
    return lists.flatMap((g) =>
      has(g, reason) || has(g, code) ? NONE : hit(g.line),
    );
  };

// BR-CO-26: the seller has an identifier, a legal registration identifier or a VAT identifier.
const co26: Check = (doc, syntax) =>
  groups(doc, "BG-4").flatMap((seller) => {
    const identified = vals(seller, "BT-29").some(
      (v) => syntax === "CII" || v.attrs.schemeID !== "SEPA",
    );
    return identified || has(seller, "BT-30") || has(seller, "BT-31")
      ? NONE
      : hit();
  });

// BR-CO-05 to BR-CO-08: the official test of both syntaxes is true(). Whether a reason code and a free text reason
// "indicate the same type" is not decidable from the file, so these rules never fire.
const never: Check = () => NONE;

// BR-DEC: the number of decimals of an amount is at most 2. An amount that is no decimal fails.
const tooLong = (v: Val): boolean => {
  const d = parse(v.text.trim());
  return d === null || fractionDigits(d) > 2;
};
const tooPrecise = (v: Val): boolean => {
  const d = parse(v.text.trim());
  return d === null || cmp(round2(d), d) !== 0;
};
const decimalsOf =
  (
    group: string | null,
    id: string,
    bad: (v: Val) => boolean = tooLong,
    inLine = false,
  ): Check =>
  (doc) => {
    const owners =
      group === null
        ? [doc]
        : inLine
          ? groups(doc, "BG-25").flatMap((line) => groups(line, group))
          : groups(doc, group);
    return owners.flatMap((g) =>
      vals(g, id)
        .filter(bad)
        .slice(0, 1)
        .map(() => (g.line === undefined ? {} : { line: g.line })),
    );
  };

const CHECKS: [id: string, fields: string[], check: Check][] = [
  ["BR-CO-03", ["BT-7", "BT-8"], co03],
  ["BR-CO-04", ["BG-25", "BT-151"], co04],
  ["BR-CO-05", ["BG-20", "BT-97", "BT-98"], never],
  ["BR-CO-06", ["BG-21", "BT-104", "BT-105"], never],
  ["BR-CO-07", ["BG-27", "BT-139", "BT-140"], never],
  ["BR-CO-08", ["BG-28", "BT-144", "BT-145"], never],
  ["BR-CO-10", ["BT-106", "BT-131"], co10],
  ["BR-CO-11", ["BT-107", "BT-92"], allowanceTotal("BT-107", "BG-20", "BT-92")],
  ["BR-CO-12", ["BT-108", "BT-99"], allowanceTotal("BT-108", "BG-21", "BT-99")],
  ["BR-CO-13", ["BT-106", "BT-107", "BT-108", "BT-109"], co13],
  ["BR-CO-14", ["BT-110", "BT-117"], co14],
  ["BR-CO-15", ["BT-5", "BT-109", "BT-110", "BT-112"], co15],
  ["BR-CO-16", ["BT-112", "BT-113", "BT-114", "BT-115"], co16],
  ["BR-CO-17", ["BT-116", "BT-117", "BT-119"], co17],
  ["BR-CO-18", ["BG-23"], co18],
  ["BR-CO-19", ["BG-14", "BT-73", "BT-74"], co19],
  ["BR-CO-20", ["BG-26", "BT-134", "BT-135"], co20],
  [
    "BR-CO-21",
    ["BG-20", "BT-97", "BT-98"],
    reasoned("BG-20", "BT-97", "BT-98", false),
  ],
  [
    "BR-CO-22",
    ["BG-21", "BT-104", "BT-105"],
    reasoned("BG-21", "BT-104", "BT-105", false),
  ],
  [
    "BR-CO-23",
    ["BG-27", "BT-139", "BT-140"],
    reasoned("BG-27", "BT-139", "BT-140", true),
  ],
  [
    "BR-CO-24",
    ["BG-28", "BT-144", "BT-145"],
    reasoned("BG-28", "BT-144", "BT-145", true),
  ],
  ["BR-CO-26", ["BT-29", "BT-30", "BT-31"], co26],
  ["BR-DEC-01", ["BT-92"], decimalsOf("BG-20", "BT-92")],
  ["BR-DEC-02", ["BT-93"], decimalsOf("BG-20", "BT-93")],
  ["BR-DEC-05", ["BT-99"], decimalsOf("BG-21", "BT-99")],
  ["BR-DEC-06", ["BT-100"], decimalsOf("BG-21", "BT-100")],
  ["BR-DEC-09", ["BT-106"], decimalsOf(null, "BT-106")],
  ["BR-DEC-10", ["BT-107"], decimalsOf(null, "BT-107")],
  ["BR-DEC-11", ["BT-108"], decimalsOf(null, "BT-108")],
  ["BR-DEC-12", ["BT-109"], decimalsOf(null, "BT-109")],
  // BR-DEC-13 and BR-DEC-15: an amount equal to itself rounded to two decimals passes, so 1.230 passes, as in the CII file.
  // The UBL file never fires these two; the statement is followed here.
  ["BR-DEC-13", ["BT-110"], decimalsOf(null, "BT-110", tooPrecise)],
  ["BR-DEC-14", ["BT-112"], decimalsOf(null, "BT-112")],
  ["BR-DEC-15", ["BT-111"], decimalsOf(null, "BT-111", tooPrecise)],
  ["BR-DEC-16", ["BT-113"], decimalsOf(null, "BT-113")],
  ["BR-DEC-17", ["BT-114"], decimalsOf(null, "BT-114")],
  ["BR-DEC-18", ["BT-115"], decimalsOf(null, "BT-115")],
  ["BR-DEC-19", ["BT-116"], decimalsOf("BG-23", "BT-116")],
  ["BR-DEC-20", ["BT-117"], decimalsOf("BG-23", "BT-117")],
  ["BR-DEC-23", ["BT-131"], decimalsOf("BG-25", "BT-131")],
  ["BR-DEC-24", ["BT-136"], decimalsOf("BG-27", "BT-136", tooLong, true)],
  ["BR-DEC-25", ["BT-137"], decimalsOf("BG-27", "BT-137", tooLong, true)],
  ["BR-DEC-27", ["BT-141"], decimalsOf("BG-28", "BT-141", tooLong, true)],
  ["BR-DEC-28", ["BT-142"], decimalsOf("BG-28", "BT-142", tooLong, true)],
];

export const CALC_RULES: En16931Rule[] = CHECKS.map(([id, fields, check]) => ({
  id,
  level: { UBL: "fatal", CII: "fatal" },
  sentence: SENTENCE[id],
  fields,
  check,
}));
