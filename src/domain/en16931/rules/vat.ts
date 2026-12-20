import { abs, add, cmp, mul, parse, roundHalfUp, sub, type Decimal } from "../decimal";
import type { En16931Hit, En16931Rule, Group } from "../model";
import { VAT_SENTENCES } from "./vat-sentences";

type Syntax = "UBL" | "CII";
type Check = (doc: Group, syntax: Syntax) => En16931Hit[];

const ZERO = parse("0") as Decimal;
const ONE = parse("1") as Decimal;
const TEN = BigInt(10);
const first = (g: Group, id: string): string | undefined => g.bt[id]?.[0]?.text;
const has = (g: Group, id: string): boolean => (g.bt[id]?.length ?? 0) > 0;
const groups = (g: Group, id: string): Group[] => g.bg[id] ?? [];

/** One tax category element: its code, whether its scheme is VAT, its rate text and what the breakdown rules read. */
interface Cat {
  code: string;
  vat: boolean;
  rate?: string;
  line?: number;
  basis?: string;
  tax?: string;
  reason: boolean;
  reasonCode: boolean;
}

function toCat(g: Group, owner: Group): Cat {
  const scheme = first(g, "SCHEME");
  return {
    code: (first(g, "CODE") ?? "").trim(),
    vat: scheme !== undefined && scheme.trim().toUpperCase() === "VAT",
    rate: first(g, "RATE"),
    line: owner.line,
    basis: first(owner, "BT-116"),
    tax: first(owner, "BT-117"),
    reason: has(g, "EXEMPTION-REASON"),
    reasonCode: has(g, "EXEMPTION-REASON-CODE"),
  };
}

/** The decimal of a text, or null when the text is no decimal; undefined when there is no text at all. */
const num = (text: string | undefined): Decimal | null | undefined => (text === undefined ? undefined : parse(text.trim()));

/** The decimal without trailing zeros as a map key, so 20 and 20.00 are one rate. */
function rateKey(d: Decimal): string {
  let { n, s } = d;
  while (s > 0 && n % TEN === BigInt(0)) {
    n /= TEN;
    s--;
  }
  return `${n}/${s}`;
}

interface Acc {
  sum: Decimal;
  bad: boolean;
}
/** Lines, charges and allowances of one category (and rate), and how many items fed them. */
interface Bucket {
  line: Acc;
  charge: Acc;
  allow: Acc;
  items: number;
}
interface Sums {
  all: Bucket;
  rate: Map<string, Bucket>;
}
type Kind = "line" | "charge" | "allow";

const bucket = (): Bucket => ({ line: { sum: ZERO, bad: false }, charge: { sum: ZERO, bad: false }, allow: { sum: ZERO, bad: false }, items: 0 });

function put(b: Bucket, kind: Kind, amount: Decimal | null | undefined): void {
  b.items++;
  if (amount === undefined) return;
  const acc = b[kind];
  if (amount === null) acc.bad = true;
  else acc.sum = add(acc.sum, amount);
}

interface Facts {
  lines: Cat[];
  allowances: Cat[];
  charges: Cat[];
  breakdowns: Cat[];
  sums: Map<string, Sums>;
  hasLines: boolean;
}

/**
 * Feeds the sums of every code and rate an item names. Codes and rates of one item combine as the Schematron predicates do.
 * Only the nine family codes get sums, and only S, IG and IP sums per rate (the only ones BR-xx-08 reads), so the work stays linear in the categories (S1 HIGH 1).
 */
function spread(sums: Map<string, Sums>, cats: Cat[], kind: Kind, amount: Decimal | null | undefined): void {
  const rates = new Set<string>();
  for (const c of cats) {
    const d = num(c.rate);
    if (d) rates.add(rateKey(d));
  }
  for (const code of new Set(cats.map((c) => c.code))) {
    const perRate = PER_RATE.get(code);
    if (perRate === undefined) continue;
    let entry = sums.get(code);
    if (!entry) sums.set(code, (entry = { all: bucket(), rate: new Map() }));
    put(entry.all, kind, amount);
    if (!perRate) continue;
    for (const rk of rates) {
      let b = entry.rate.get(rk);
      if (!b) entry.rate.set(rk, (b = bucket()));
      put(b, kind, amount);
    }
  }
}

const EMPTY = bucket();
const cache = new WeakMap<Group, Facts>();

/** One pass over the document; every rule reads the result. */
function facts(root: Group): Facts {
  const known = cache.get(root);
  if (known) return known;
  const sums = new Map<string, Sums>();
  const lines: Cat[] = [];
  const allowances: Cat[] = [];
  const charges: Cat[] = [];
  const fromGroup = (g: Group): Cat[] => groups(g, "TAX-CATEGORY").map((c) => toCat(c, g));
  const lineGroups = groups(root, "BG-25");
  for (const line of lineGroups) {
    const cats = fromGroup(line);
    for (const c of cats) lines.push(c);
    spread(sums, cats, "line", num(first(line, "BT-131")));
  }
  for (const g of groups(root, "BG-20")) {
    const cats = fromGroup(g);
    for (const c of cats) allowances.push(c);
    spread(sums, cats, "allow", num(first(g, "BT-92")));
  }
  for (const g of groups(root, "BG-21")) {
    const cats = fromGroup(g);
    for (const c of cats) charges.push(c);
    spread(sums, cats, "charge", num(first(g, "BT-99")));
  }
  const breakdowns = groups(root, "BG-23").flatMap(fromGroup);
  const result = { lines, allowances, charges, breakdowns, sums, hasLines: lineGroups.length > 0 };
  cache.set(root, result);
  return result;
}

interface Family {
  id: string;
  code: string;
  /** Which seller identifiers BR-xx-02 to 04 accept: any VAT or tax identifier, or the VAT identifiers only; none for O. */
  seller: "any" | "vat" | "none";
  /** The buyer identifiers the family wants: none, the VAT identifier, or the VAT identifier or the legal registration. */
  buyer: "none" | "vat" | "vat-or-legal";
  rate: "positive" | "zero" | "absent" | "nonnegative";
  /** BR-xx-08 per rate, and BR-xx-09 as taxable amount times rate. */
  perRate: boolean;
  /** BR-xx-10: a reason is forbidden (S, Z, IG, IP) or required. */
  reason: "forbidden" | "required";
}

const FAMILIES: Family[] = [
  { id: "S", code: "S", seller: "any", buyer: "none", rate: "positive", perRate: true, reason: "forbidden" },
  { id: "Z", code: "Z", seller: "any", buyer: "none", rate: "zero", perRate: false, reason: "forbidden" },
  { id: "E", code: "E", seller: "any", buyer: "none", rate: "zero", perRate: false, reason: "required" },
  { id: "AE", code: "AE", seller: "any", buyer: "vat-or-legal", rate: "zero", perRate: false, reason: "required" },
  { id: "IC", code: "K", seller: "vat", buyer: "vat", rate: "zero", perRate: false, reason: "required" },
  { id: "G", code: "G", seller: "vat", buyer: "none", rate: "zero", perRate: false, reason: "required" },
  { id: "O", code: "O", seller: "none", buyer: "none", rate: "absent", perRate: false, reason: "required" },
  // The CII file of 1.3.17 swaps the ids BR-IG and BR-IP; here both syntaxes key the ids by the category code (L, M).
  { id: "IG", code: "L", seller: "any", buyer: "none", rate: "nonnegative", perRate: true, reason: "forbidden" },
  { id: "IP", code: "M", seller: "any", buyer: "none", rate: "nonnegative", perRate: true, reason: "forbidden" },
];

/** Whether a family code has sums per rate; codes outside the nine families have no entry. */
const PER_RATE = new Map(FAMILIES.map((f) => [f.code, f.perRate]));

const matching = (cats: Cat[], f: Family): Cat[] => cats.filter((c) => c.code === f.code && c.vat);
/** One hit at the root, a fresh array per call so no caller shares it. */
const one = (): En16931Hit[] => [{}];

/** Hits of a rule whose context is the whole document in UBL and each context element in CII. */
function contextHits(syntax: Syntax, items: Cat[], failing: (item: Cat) => boolean): En16931Hit[] {
  const bad = items.filter(failing);
  if (bad.length === 0) return [];
  return syntax === "UBL" ? one() : bad.map((c) => (c.line === undefined ? {} : { line: c.line }));
}

const parties = (root: Group) => {
  const exists = (bg: string, bt: string) => groups(root, bg).some((g) => has(g, bt));
  return {
    sellerAny: exists("BG-4", "BT-31") || exists("BG-4", "BT-32") || exists("BG-11", "BT-63"),
    sellerVat: exists("BG-4", "BT-31") || exists("BG-11", "BT-63"),
    buyerVat: exists("BG-7", "BT-48"),
    buyerLegal: exists("BG-7", "BT-47"),
  };
};

function partiesOk(root: Group, f: Family): boolean {
  const p = parties(root);
  if (f.seller === "none") return !p.sellerVat && !p.buyerVat;
  const seller = f.seller === "any" ? p.sellerAny : p.sellerVat;
  const buyer = f.buyer === "none" ? true : f.buyer === "vat" ? p.buyerVat : p.buyerVat || p.buyerLegal;
  return seller && buyer;
}

function rateOk(f: Family, text: string | undefined): boolean {
  if (f.rate === "absent") return text === undefined;
  const d = num(text);
  if (!d) return false;
  const c = cmp(d, ZERO);
  return f.rate === "positive" ? c > 0 : f.rate === "zero" ? c === 0 : c >= 0;
}

/** BR-xx-01 as the text states it: a line, document level allowance or charge has the code, and the VAT breakdown does not hold it exactly once (for S, IG and IP: at all, as the official files hold one breakdown per rate). */
function checkCount(f: Family): Check {
  return (root) => {
    const x = facts(root);
    const used = matching(x.lines, f).length + matching(x.allowances, f).length + matching(x.charges, f).length;
    const held = matching(x.breakdowns, f).length;
    // A category with rates (S, IG, IP) has one breakdown per rate, so only none at all is a miss.
    return used > 0 && (f.perRate ? held === 0 : held !== 1) ? one() : [];
  };
}

const checkParties = (f: Family, pick: (x: Facts) => Cat[]): Check => (root, syntax) => {
  const x = facts(root);
  const ok = partiesOk(root, f);
  return contextHits(syntax, matching(pick(x), f), () => !ok);
};

const checkRate = (f: Family, pick: (x: Facts) => Cat[]): Check => (root) => {
  const x = facts(root);
  const bad = matching(pick(x), f).filter((c) => !rateOk(f, c.rate));
  return bad.map((c) => (c.line === undefined ? {} : { line: c.line }));
};

/** A breakdown row of the family: scheme VAT, except for the CII breakdowns of S and Z, whose rules do not test it. */
const rows = (x: Facts, f: Family, syntax: Syntax): Cat[] =>
  x.breakdowns.filter((c) => c.code === f.code && (c.vat || (syntax === "CII" && (f.id === "S" || f.id === "Z"))));

function total(b: Bucket, syntax: Syntax): Decimal {
  const r = (d: Decimal) => (syntax === "CII" ? roundHalfUp(d, 2) : d);
  return sub(add(r(b.line.sum), r(b.charge.sum)), r(b.allow.sum));
}

/** BR-xx-08: the taxable amount of a breakdown against the lines, charges and allowances of its category (and rate). */
function checkTaxable(f: Family): Check {
  return (root, syntax) => {
    const x = facts(root);
    const entry = x.sums.get(f.code);
    const failing = (c: Cat): boolean => {
      let b: Bucket | undefined = entry?.all;
      if (f.perRate) {
        const rate = num(c.rate);
        if (rate === undefined) return false;
        if (rate === null) return true;
        b = entry?.rate.get(rateKey(rate));
        if (!b && syntax === "UBL") return true;
      } else if (syntax === "UBL" && !x.hasLines) return true;
      const basis = num(c.basis);
      if (!basis) return true;
      const sums = b ?? EMPTY;
      if (sums.line.bad || sums.charge.bad || sums.allow.bad) return true;
      const t = total(sums, syntax);
      // CII BR-O-08 compares exactly (R1 MEDIUM-1); the other CII category sums keep their slack of 1.
      if ((syntax === "UBL") !== f.perRate || (syntax === "CII" && f.id === "O")) return cmp(basis, t) !== 0;
      return !(cmp(sub(basis, ONE), t) < 0 && cmp(t, add(basis, ONE)) < 0);
    };
    return rows(x, f, syntax).filter(failing).map(() => ({}));
  };
}

/** BR-xx-09: the tax amount of a breakdown is zero, or (S, IG, IP) the taxable amount times the rate within one. */
function checkTax(f: Family): Check {
  return (root, syntax) => {
    const failing = (c: Cat): boolean => {
      const tax = num(c.tax);
      if (!tax) return true;
      if (!f.perRate) return cmp(tax, ZERO) !== 0;
      const basis = num(c.basis);
      const rate = num(c.rate);
      if (!basis || !rate) return true;
      const rounded = roundHalfUp(mul(abs(basis), rate), 0);
      const expected: Decimal = { n: rounded.n, s: 2 };
      return !(cmp(sub(abs(tax), ONE), expected) < 0 && cmp(add(abs(tax), ONE), expected) > 0);
    };
    return rows(facts(root), f, syntax).filter(failing).map(() => ({}));
  };
}

/** BR-xx-10: presence of an exemption reason or its code, as the official tests state it. */
const checkReason = (f: Family): Check => (root, syntax) => {
  const present = (c: Cat) => c.reason || c.reasonCode;
  return rows(facts(root), f, syntax)
    .filter((c) => (f.reason === "forbidden" ? present(c) : !present(c)))
    .map(() => ({}));
};

const anyBreakdown = (root: Group, f: Family): Cat[] => matching(facts(root).breakdowns, f);

/** BR-IC-11 and BR-IC-12: a breakdown of the category needs a delivery or invoicing period date (11) or a delivery country (12). */
function checkIntra(kind: "date" | "country"): Check {
  const f = FAMILIES[4];
  return (root, syntax) => {
    const held = anyBreakdown(root, f);
    if (held.length === 0) return [];
    const delivery = groups(root, "BG-13");
    const date = first(root, "BT-72") ?? delivery.map((g) => first(g, "BT-72")).find((t) => t !== undefined);
    const period = groups(root, "BG-14").some((g) => has(g, "BT-73") || has(g, "BT-74")) || (syntax === "UBL" && has(root, "BT-8"));
    const country = delivery.flatMap((g) => groups(g, "BG-15")).map((g) => first(g, "BT-80")).find((t) => t !== undefined);
    const ok =
      kind === "date"
        ? period || (syntax === "UBL" ? (date ?? "").length > 1 : date !== undefined)
        : syntax === "UBL"
          ? (country ?? "").length > 1
          : country !== undefined;
    return ok ? [] : syntax === "UBL" ? one() : held.map(() => ({}));
  };
}

/** BR-O-11 to BR-O-14: with a not subject breakdown, no breakdown, line, allowance or charge has another VAT category. */
function checkOnly(pick: (x: Facts) => Cat[]): Check {
  const f = FAMILIES[6];
  return (root, syntax) => {
    const held = anyBreakdown(root, f);
    if (held.length === 0) return [];
    const other = pick(facts(root)).some((c) => c.vat && c.code !== f.code);
    return !other ? [] : syntax === "UBL" ? one() : held.map(() => ({}));
  };
}

function table(f: Family): Array<[number, Check]> {
  const entries: Array<[number, Check]> = [
    [1, checkCount(f)],
    [2, checkParties(f, (x) => x.lines)],
    [3, checkParties(f, (x) => x.allowances)],
    [4, checkParties(f, (x) => x.charges)],
    [5, checkRate(f, (x) => x.lines)],
    [6, checkRate(f, (x) => x.allowances)],
    [7, checkRate(f, (x) => x.charges)],
    [8, checkTaxable(f)],
    [9, checkTax(f)],
    [10, checkReason(f)],
  ];
  if (f.id === "IC") entries.push([11, checkIntra("date")], [12, checkIntra("country")]);
  if (f.id === "O") {
    entries.push([11, checkOnly((x) => x.breakdowns)], [12, checkOnly((x) => x.lines)]);
    entries.push([13, checkOnly((x) => x.allowances)], [14, checkOnly((x) => x.charges)]);
  }
  return entries;
}

const PARTY = ["BT-31", "BT-32", "BT-63", "BT-47", "BT-48"];
/** The fields a rule reads, by the number of the rule in its family. */
const FIELDS: Record<number, string[]> = {
  1: ["BG-23", "BT-118", "BT-151", "BT-95", "BT-102"],
  2: ["BT-151", ...PARTY],
  3: ["BT-95", ...PARTY],
  4: ["BT-102", ...PARTY],
  5: ["BT-151", "BT-152"],
  6: ["BT-95", "BT-96"],
  7: ["BT-102", "BT-103"],
  8: ["BT-116", "BT-118", "BT-119", "BT-131", "BT-92", "BT-99"],
  9: ["BT-116", "BT-117", "BT-118", "BT-119"],
  10: ["BT-118", "BT-120", "BT-121"],
  11: ["BT-118", "BT-72", "BT-73", "BT-74"],
  12: ["BT-118", "BT-80"],
};

function build(): En16931Rule[] {
  const out: En16931Rule[] = [];
  for (const f of FAMILIES) {
    for (const [n, check] of table(f)) {
      const id = `BR-${f.id}-${String(n).padStart(2, "0")}`;
      const sentence = VAT_SENTENCES[id];
      if (sentence === undefined) throw new Error(`no sentence for ${id}`);
      out.push({ id, level: { UBL: "fatal", CII: "fatal" }, sentence, fields: FIELDS[n] ?? [], check });
    }
  }
  return out;
}

export const VAT_RULES: En16931Rule[] = build();
