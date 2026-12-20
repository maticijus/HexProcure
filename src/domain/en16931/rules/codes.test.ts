import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  loadOfficialCases,
  loadOfficialDocuments,
} from "@/lib/einvoice/en16931-official.test-support";
import { readEInvoiceXml } from "@/lib/einvoice/xml-tree";
import { validateEn16931 } from "../evaluate";
import { CODE_RULES } from "./codes";

// Path B (no code list of release 1.3.17 enters the repository): these rules ship, every other code list rule is left out.
const SHIPPED = [
  "BR-CL-03",
  "BR-CL-04",
  "BR-CL-05",
  "BR-CL-06",
  "BR-CL-17",
  "BR-CL-18",
  "BR-CL-24",
];
const LEFT_OUT = [
  "BR-CL-01",
  "BR-CL-07",
  "BR-CL-08",
  "BR-CL-10",
  "BR-CL-11",
  "BR-CL-13",
  "BR-CL-14",
  "BR-CL-15",
  "BR-CL-16",
  "BR-CL-19",
  "BR-CL-20",
  "BR-CL-21",
  "BR-CL-22",
  "BR-CL-23",
  "BR-CL-25",
  "BR-CL-26",
  "BR-CO-09",
];
// Planner count of the official expectations of the shipped rules: 2 + 2 + 2 + 2 + 2 + 4 + 4.
const TOTAL = 18;
// The credit note case of BR-CL-18 holds a cac:InvoiceLine under a CreditNote root, which the credit note table does not read.
// Listed exceptions: expectations that do not pass, each with its reason.
const EXCEPTIONS = new Map<string, string>([
  [
    "ubl-creditnote/BR-CL-18.xml#1 error",
    "cac:InvoiceLine under a CreditNote root (T2 ruling)",
  ],
]);

describe("EN 16931 code rules, path B", () => {
  it("ships the seven rules and no other code list rule", () => {
    expect(CODE_RULES.map((r) => r.id).sort()).toEqual([...SHIPPED].sort());
    for (const id of LEFT_OUT)
      expect(CODE_RULES.some((r) => r.id === id)).toBe(false);
  });

  it("matches the official expectations of the shipped rules", () => {
    const cases = loadOfficialCases().filter((c) => SHIPPED.includes(c.ruleId));
    expect(cases).toHaveLength(TOTAL);
    let passed = 0;
    const missed: string[] = [];
    for (const c of cases) {
      const key = `${c.set}/${c.file}#${c.index} ${c.expect}`;
      let ok = false;
      try {
        const failed = validateEn16931(readEInvoiceXml(c.xml)).failed.find(
          (f) => f.id === c.ruleId,
        );
        ok =
          c.expect === "success" ? failed === undefined : failed !== undefined;
      } catch {
        ok = false;
      }
      if (ok) passed++;
      else missed.push(key);
    }
    console.log(
      `EN 16931 official codes: ${passed} of ${cases.length} expectations, ${SHIPPED.length} rules`,
    );
    console.log(`not passed: ${missed.join("; ")}`);
    expect(missed.sort()).toEqual([...EXCEPTIONS.keys()].sort());
  });

  it("holds no shipped rule on the official whole documents", () => {
    const bad: string[] = [];
    const documents = loadOfficialDocuments();
    for (const d of documents) {
      const failed = validateEn16931(readEInvoiceXml(d.xml)).failed.filter(
        (x) => SHIPPED.includes(x.id),
      );
      if (failed.length)
        bad.push(`${d.set}/${d.file}: ${failed.map((x) => x.id).join(",")}`);
    }
    console.log(
      `EN 16931 official documents, code rules: ${documents.length} documents, ${bad.length} with a failed code rule`,
    );
    expect(documents.length).toBeGreaterThan(0);
    expect(bad).toEqual([]);
  });
});

describe("EN 16931 own cases, codes", () => {
  const dir = join(
    __dirname,
    "../../../lib/einvoice/__fixtures__/own-cases/codes",
  );
  const pairs = [
    ["BR-CL-03-1", "BR-CL-03"],
    ["BR-CL-03-2", "BR-CL-03"],
    ["BR-CL-04-1", "BR-CL-04"],
    ["BR-CL-05-1", "BR-CL-05"],
    ["BR-CL-06-1", "BR-CL-06"],
    ["BR-CL-06-2", "BR-CL-06"],
    ["BR-CL-17-1", "BR-CL-17"],
    ["BR-CL-18-1", "BR-CL-18"],
    ["BR-CL-18-2", "BR-CL-18"],
    ["BR-CL-24-1", "BR-CL-24"],
  ] as const;
  const run = (name: string) =>
    validateEn16931(
      readEInvoiceXml(new Uint8Array(readFileSync(join(dir, name)))),
    ).failed.map((f) => f.id);

  it("holds ten failing CII fragments with a passing twin each and nothing else", () => {
    expect(readdirSync(dir).sort()).toEqual(
      pairs.flatMap(([n]) => [`${n}-fail.xml`, `${n}-pass.xml`]).concat("BR-CL-03-xbb-pass.xml").sort(),
    );
  });

  it("BR-CL-03-xbb-pass: a currency ISO 4217 holds and Intl leaves out passes BR-CL-03", () => {
    expect(run("BR-CL-03-xbb-pass.xml")).not.toContain("BR-CL-03");
  });

  for (const [name, rule] of pairs) {
    it(`${name}: the failing fragment fails ${rule}, its twin passes it`, () => {
      expect(run(`${name}-fail.xml`)).toContain(rule);
      expect(run(`${name}-pass.xml`)).not.toContain(rule);
    });
  }

  it("fails only the named rule of this batch in each fragment", () => {
    for (const [name, rule] of pairs) {
      expect(
        run(`${name}-fail.xml`).filter((id) => SHIPPED.includes(id)),
      ).toEqual([rule]);
      expect(
        run(`${name}-pass.xml`).filter((id) => SHIPPED.includes(id)),
      ).toEqual([]);
    }
  });
});
