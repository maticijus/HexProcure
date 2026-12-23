import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { EInvoiceRefusal } from "@/domain/einvoice";
import { readEInvoiceXml } from "@/lib/einvoice/xml-tree";
import {
  loadOfficialCases,
  loadOfficialDocuments,
} from "@/lib/einvoice/en16931-official.test-support";
import { bindEn16931 } from "../bind";
import { validateEn16931 } from "../evaluate";
import { countWork } from "../work.test-support";
import type { En16931Result } from "../result";
import { CORE_RULES } from "./core";

// The batch: BR-01 to BR-65 as the rule table holds them, and the two Italian rules BR-B-01 and BR-B-02.
const BATCH = [
  ..."01 02 03 04 05 06 07 08 09 10 11 12 13 14 15 16 17 18 19 20 21 22 23 24 25 26 27 28 29 30 31 32 33 36 37 38 41 42 43 44 45 46 47 48 49 50 51 52 53 54 55 56 57 61 62 63 64 65"
    .split(" ")
    .map((n) => `BR-${n}`),
  "BR-B-01",
  "BR-B-02",
];
// Rules of the batch that no official file has a case for.
const WITHOUT_CASE = ["BR-B-01", "BR-B-02"];
const TOTAL = 312;
const OWN = join(
  __dirname,
  "..",
  "..",
  "..",
  "lib",
  "einvoice",
  "__fixtures__",
  "own-cases",
  "core",
);

const batch = new Set(BATCH);

describe("EN 16931 official core cases", () => {
  const expectations = loadOfficialCases().filter((c) => batch.has(c.ruleId));
  const cache = new Map<string, En16931Result | string>();
  const run = (c: (typeof expectations)[number]): En16931Result | string => {
    const key = `${c.set}/${c.file}#${c.index}`;
    let result = cache.get(key);
    if (result === undefined) {
      try {
        result = validateEn16931(readEInvoiceXml(c.xml));
      } catch (error) {
        if (!(error instanceof EInvoiceRefusal)) throw error;
        result = error.rule;
      }
      cache.set(key, result);
    }
    return result;
  };

  it("fixes the total of expectations of the batch", () => {
    expect(expectations).toHaveLength(TOTAL);
    const withCase = new Set(expectations.map((c) => c.ruleId));
    expect(BATCH.filter((id) => !withCase.has(id))).toEqual(WITHOUT_CASE);
  });

  it("fails each rule exactly where the official expectation says, with its level", () => {
    const notPassed: string[] = [];
    let passed = 0;
    for (const c of expectations) {
      const result = run(c);
      const where = `${c.set}/${c.file}#${c.index} ${c.ruleId} expects ${c.expect}`;
      if (typeof result === "string") {
        notPassed.push(`${where}: refused ${result}`);
        continue;
      }
      const found = result.failed.find((f) => f.id === c.ruleId);
      const ok =
        c.expect === "success"
          ? found === undefined
          : found !== undefined &&
            found.level === (c.expect === "error" ? "fatal" : "warning");
      if (ok) passed++;
      else
        notPassed.push(`${where}: got ${found ? found.level : "no failure"}`);
    }
    const rules = new Set(expectations.map((c) => c.ruleId)).size;
    console.log(
      `EN 16931 official core: ${passed} of ${expectations.length} expectations, ${rules} rules`,
    );
    expect(notPassed).toEqual([]);
    expect(passed).toBe(TOTAL);
  });

  it("holds no failure of the batch over the 62 official whole documents", () => {
    const documents = loadOfficialDocuments();
    expect(documents).toHaveLength(62);
    const failures: string[] = [];
    for (const d of documents) {
      const result = validateEn16931(readEInvoiceXml(d.xml));
      for (const f of result.failed)
        if (batch.has(f.id))
          failures.push(`${d.set}/${d.file}: ${f.id} x${f.count}`);
    }
    expect(failures).toEqual([]);
  });
});

describe("core rule registry", () => {
  it("holds one rule per id of the batch, once", () => {
    expect(CORE_RULES.map((r) => r.id).sort()).toEqual([...BATCH].sort());
  });

  it("has the level of the rule table: BR-51 is a warning in UBL and fatal in CII, every other rule is fatal", () => {
    for (const rule of CORE_RULES) {
      const expected =
        rule.id === "BR-51"
          ? { UBL: "warning", CII: "fatal" }
          : { UBL: "fatal", CII: "fatal" };
      expect(rule.level, rule.id).toEqual(expected);
      expect(rule.sentence.length, rule.id).toBeGreaterThan(10);
      expect(rule.fields.length, rule.id).toBeGreaterThan(0);
    }
  });
});

describe("EN 16931 own core cases", () => {
  const files = readdirSync(OWN)
    .filter((f) => f.endsWith(".xml"))
    .sort();
  const parse = (name: string) => {
    const [rule, kind, syntax] = name.replace(/\.xml$/, "").split(".");
    return { rule, kind, syntax };
  };

  it("has a passing and a failing fragment for each rule without an official case", () => {
    for (const id of WITHOUT_CASE) {
      for (const syntax of ["ubl", "cii"]) {
        expect(files, `${id} ${syntax}`).toEqual(
          expect.arrayContaining([
            `${id}.pass.${syntax}.xml`,
            `${id}.fail.${syntax}.xml`,
          ]),
        );
      }
    }
  });

  it("has ten failing CII fragments for ten other rules, each with a passing twin", () => {
    const failing = files
      .map(parse)
      .filter(
        (p) =>
          p.kind === "fail" &&
          p.syntax === "cii" &&
          !WITHOUT_CASE.includes(p.rule),
      );
    expect(new Set(failing.map((p) => p.rule)).size).toBe(10);
    for (const p of failing) expect(files).toContain(`${p.rule}.pass.cii.xml`);
  });

  it.each(files)(
    "%s: the rule fails exactly in the failing fragment",
    (name) => {
      const { rule, kind, syntax } = parse(name);
      expect(batch.has(rule)).toBe(true);
      expect(["pass", "fail"]).toContain(kind);
      const document = readEInvoiceXml(
        new Uint8Array(readFileSync(join(OWN, name))),
      );
      expect(document.format).toBe(syntax.toUpperCase());
      const failed = validateEn16931(document).failed.map((f) => f.id);
      if (kind === "fail") expect(failed).toContain(rule);
      else expect(failed).not.toContain(rule);
    },
  );
});

// A check is linear in the size of the document. Each file below stays inside the reader limits (5 MiB, 50,000
// elements) and repeats the values of one field, which a check that compares every value with every other value
// turns into seconds of CPU.
describe("core batch time on large documents inside the reader limits", () => {
  const CII_OPEN =
    '<?xml version="1.0" encoding="UTF-8"?><rsm:CrossIndustryInvoice xmlns:rsm="urn:un:unece:uncefact:data:standard:CrossIndustryInvoice:100" xmlns:ram="urn:un:unece:uncefact:data:standard:ReusableAggregateBusinessInformationEntity:100" xmlns:udt="urn:un:unece:uncefact:data:standard:UnqualifiedDataType:100"><rsm:SupplyChainTradeTransaction>';
  const CII_CLOSE =
    "</rsm:SupplyChainTradeTransaction></rsm:CrossIndustryInvoice>";
  const repeat = (n: number, value: (i: number) => string) =>
    Array.from({ length: n }, (_, i) => value(i)).join("");
  // Rules run on the bound document, so the count holds the work of the rules alone.
  const workOfCore = (xml: string) => {
    const document = readEInvoiceXml(new TextEncoder().encode(xml));
    const { doc } = bindEn16931(document);
    const { result, reads, writes, steps } = countWork(doc, ["text"], () =>
      CORE_RULES.filter((rule) => rule.check(doc, document.format).length > 0).map((rule) => rule.id),
    );
    console.log(`core rules work: ${reads} text reads, ${writes} map and set writes, ${steps} array steps`);
    return { failed: result, work: reads + writes + steps };
  };

  it("BR-17: a payee and a seller with 24,000 identifiers each, none shared, in linear work", () => {
    const n = 24_000;
    const xml =
      CII_OPEN +
      "<ram:ApplicableHeaderTradeAgreement><ram:SellerTradeParty><ram:Name>Seller</ram:Name>" +
      repeat(n, (i) => `<ram:ID>S${i}</ram:ID>`) +
      "</ram:SellerTradeParty></ram:ApplicableHeaderTradeAgreement>" +
      "<ram:ApplicableHeaderTradeSettlement><ram:PayeeTradeParty><ram:Name>Payee</ram:Name>" +
      repeat(n, (i) => `<ram:ID>P${i}</ram:ID>`) +
      "</ram:PayeeTradeParty></ram:ApplicableHeaderTradeSettlement>" +
      CII_CLOSE;
    const { failed, work } = workOfCore(xml);
    expect(failed).not.toContain("BR-17");
    expect(work).toBeLessThan(10 * 2 * n);
  });

  it("BR-29 and BR-30: a document and a line period with 12,000 start and 12,000 end dates each, every end a day earlier, in linear work", () => {
    const n = 12_000;
    const dates = (day: string) =>
      repeat(
        n,
        () =>
          `<udt:DateTimeString format="102">202401${day}</udt:DateTimeString>`,
      );
    const period = `<ram:BillingSpecifiedPeriod><ram:StartDateTime>${dates("31")}</ram:StartDateTime><ram:EndDateTime>${dates("30")}</ram:EndDateTime></ram:BillingSpecifiedPeriod>`;
    const xml =
      CII_OPEN +
      `<ram:IncludedSupplyChainTradeLineItem><ram:SpecifiedLineTradeSettlement>${period}</ram:SpecifiedLineTradeSettlement></ram:IncludedSupplyChainTradeLineItem>` +
      `<ram:ApplicableHeaderTradeSettlement>${period}</ram:ApplicableHeaderTradeSettlement>` +
      CII_CLOSE;
    const { failed, work } = workOfCore(xml);
    expect(failed).toEqual(expect.arrayContaining(["BR-29", "BR-30"]));
    expect(work).toBeLessThan(10 * 4 * n);
  });
});
