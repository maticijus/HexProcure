import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { EInvoiceRefusal } from "@/domain/einvoice";
import { loadOfficialCases, loadOfficialDocuments } from "@/lib/einvoice/en16931-official.test-support";
import { readEInvoiceXml } from "@/lib/einvoice/xml-tree";
import { validateEn16931 } from "../evaluate";
import { CALC_RULES } from "./calc";

const OWN = join(__dirname, "..", "..", "..", "lib", "einvoice", "__fixtures__", "own-cases", "calc");
const TOTAL = 153;
const ids = new Set(CALC_RULES.map((r) => r.id));
const inBatch = (id: string) => (id.startsWith("BR-CO-") && id !== "BR-CO-09" && id !== "BR-CO-25") || id.startsWith("BR-DEC-");
const failedIds = (xml: Uint8Array) => validateEn16931(readEInvoiceXml(xml)).failed.map((f) => f.id);

describe("calc batch rules", () => {
  it("registers the 43 rules, all fatal in both syntaxes", () => {
    expect(CALC_RULES).toHaveLength(43);
    expect(ids.size).toBe(43);
    for (const r of CALC_RULES) expect(r.level).toEqual({ UBL: "fatal", CII: "fatal" });
  });

  it("official cases of the batch", () => {
    const cases = loadOfficialCases().filter((c) => inBatch(c.ruleId));
    expect(cases).toHaveLength(TOTAL);
    let passed = 0;
    const notPassed: string[] = [];
    for (const c of cases) {
      let ok = false;
      try {
        const failed = validateEn16931(readEInvoiceXml(c.xml)).failed.find((f) => f.id === c.ruleId);
        ok = c.expect === "success" ? failed === undefined : failed !== undefined && failed.level === (c.expect === "error" ? "fatal" : "warning");
      } catch (e) {
        if (!(e instanceof EInvoiceRefusal)) throw e;
      }
      if (ok) passed++;
      else notPassed.push(`${c.set}/${c.file}#${c.index} ${c.ruleId} ${c.expect}`);
    }
    console.log(`EN 16931 official calc: ${passed} of ${cases.length} expectations, ${ids.size} rules`);
    expect(notPassed).toEqual([]);
    expect(passed).toBe(TOTAL);
  });

  const own = readdirSync(OWN).filter((f) => f.endsWith(".xml")).sort();
  it("holds 70 own fragments", () => expect(own).toHaveLength(70));
  for (const file of own) {
    const [id, syntax, kind] = file.split(".");
    it(`own case ${file}`, () => {
      const failed = failedIds(new Uint8Array(readFileSync(join(OWN, file))));
      expect(ids.has(id)).toBe(true);
      if (kind === "fail") expect(failed).toContain(id);
      else expect(failed).not.toContain(id);
      expect(["ubl", "cii"]).toContain(syntax);
    });
  }

  it("no rule of the batch fails on the 62 official documents", () => {
    const bad: string[] = [];
    for (const d of loadOfficialDocuments()) {
      for (const id of failedIds(d.xml)) if (ids.has(id)) bad.push(`${d.set}/${d.file} ${id}`);
    }
    expect(bad).toEqual([]);
  });

  it("a value the decimal type cannot parse fails the rule and never throws", () => {
    // The line sum matches the total, so only the unreadable text can make BR-CO-10 fail.
    const good = readFileSync(join(OWN, "BR-DEC-09.ubl.pass.xml"), "utf8").replace(
      "</Invoice>",
      '<cac:InvoiceLine><cbc:LineExtensionAmount currencyID="EUR">10.00</cbc:LineExtensionAmount></cac:InvoiceLine></Invoice>',
    );
    const failedOn = (text: string) => failedIds(new TextEncoder().encode(text));
    expect(failedOn(good)).not.toContain("BR-CO-10");
    const bad = good.replace("10.00", "abc");
    expect(failedOn(bad)).toEqual(expect.arrayContaining(["BR-CO-10", "BR-DEC-09"]));
  });
});
