import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { loadOfficialCases, loadOfficialDocuments } from "./en16931-official.test-support";

const ROOT = join(__dirname, "__fixtures__", "en16931");

// The 223 business rule ids of the official artefacts, typed from the rule table of the plan.
const RULE_IDS: readonly string[] = [
  "BR-01", "BR-02", "BR-03", "BR-04", "BR-05", "BR-06", "BR-07", "BR-08",
  "BR-09", "BR-10", "BR-11", "BR-12", "BR-13", "BR-14", "BR-15", "BR-16",
  "BR-17", "BR-18", "BR-19", "BR-20", "BR-21", "BR-22", "BR-23", "BR-24",
  "BR-25", "BR-26", "BR-27", "BR-28", "BR-29", "BR-30", "BR-31", "BR-32",
  "BR-33", "BR-36", "BR-37", "BR-38", "BR-41", "BR-42", "BR-43", "BR-44",
  "BR-45", "BR-46", "BR-47", "BR-48", "BR-49", "BR-50", "BR-51", "BR-52",
  "BR-53", "BR-54", "BR-55", "BR-56", "BR-57", "BR-61", "BR-62", "BR-63",
  "BR-64", "BR-65", "BR-AE-01", "BR-AE-02", "BR-AE-03", "BR-AE-04", "BR-AE-05", "BR-AE-06",
  "BR-AE-07", "BR-AE-08", "BR-AE-09", "BR-AE-10", "BR-B-01", "BR-B-02", "BR-CL-01", "BR-CL-03",
  "BR-CL-04", "BR-CL-05", "BR-CL-06", "BR-CL-07", "BR-CL-08", "BR-CL-10", "BR-CL-11", "BR-CL-13",
  "BR-CL-14", "BR-CL-15", "BR-CL-16", "BR-CL-17", "BR-CL-18", "BR-CL-19", "BR-CL-20", "BR-CL-21",
  "BR-CL-22", "BR-CL-23", "BR-CL-24", "BR-CL-25", "BR-CL-26", "BR-CO-03", "BR-CO-04", "BR-CO-05",
  "BR-CO-06", "BR-CO-07", "BR-CO-08", "BR-CO-09", "BR-CO-10", "BR-CO-11", "BR-CO-12", "BR-CO-13",
  "BR-CO-14", "BR-CO-15", "BR-CO-16", "BR-CO-17", "BR-CO-18", "BR-CO-19", "BR-CO-20", "BR-CO-21",
  "BR-CO-22", "BR-CO-23", "BR-CO-24", "BR-CO-26", "BR-DEC-01", "BR-DEC-02", "BR-DEC-05", "BR-DEC-06",
  "BR-DEC-09", "BR-DEC-10", "BR-DEC-11", "BR-DEC-12", "BR-DEC-13", "BR-DEC-14", "BR-DEC-15", "BR-DEC-16",
  "BR-DEC-17", "BR-DEC-18", "BR-DEC-19", "BR-DEC-20", "BR-DEC-23", "BR-DEC-24", "BR-DEC-25", "BR-DEC-27",
  "BR-DEC-28", "BR-E-01", "BR-E-02", "BR-E-03", "BR-E-04", "BR-E-05", "BR-E-06", "BR-E-07",
  "BR-E-08", "BR-E-09", "BR-E-10", "BR-G-01", "BR-G-02", "BR-G-03", "BR-G-04", "BR-G-05",
  "BR-G-06", "BR-G-07", "BR-G-08", "BR-G-09", "BR-G-10", "BR-IC-01", "BR-IC-02", "BR-IC-03",
  "BR-IC-04", "BR-IC-05", "BR-IC-06", "BR-IC-07", "BR-IC-08", "BR-IC-09", "BR-IC-10", "BR-IC-11",
  "BR-IC-12", "BR-IG-01", "BR-IG-02", "BR-IG-03", "BR-IG-04", "BR-IG-05", "BR-IG-06", "BR-IG-07",
  "BR-IG-08", "BR-IG-09", "BR-IG-10", "BR-IP-01", "BR-IP-02", "BR-IP-03", "BR-IP-04", "BR-IP-05",
  "BR-IP-06", "BR-IP-07", "BR-IP-08", "BR-IP-09", "BR-IP-10", "BR-O-01", "BR-O-02", "BR-O-03",
  "BR-O-04", "BR-O-05", "BR-O-06", "BR-O-07", "BR-O-08", "BR-O-09", "BR-O-10", "BR-O-11",
  "BR-O-12", "BR-O-13", "BR-O-14", "BR-S-01", "BR-S-02", "BR-S-03", "BR-S-04", "BR-S-05",
  "BR-S-06", "BR-S-07", "BR-S-08", "BR-S-09", "BR-S-10", "BR-Z-01", "BR-Z-02", "BR-Z-03",
  "BR-Z-04", "BR-Z-05", "BR-Z-06", "BR-Z-07", "BR-Z-08", "BR-Z-09", "BR-Z-10",
];

const NO_CASE = [
  "BR-B-01", "BR-B-02", "BR-CL-08", "BR-CL-22", "BR-CL-25", "BR-CL-26",
  "BR-CO-05", "BR-CO-06", "BR-CO-07", "BR-CO-08",
  "BR-DEC-01", "BR-DEC-02", "BR-DEC-05", "BR-DEC-06", "BR-DEC-07", "BR-DEC-08",
  "BR-DEC-09", "BR-DEC-10", "BR-DEC-11", "BR-DEC-12", "BR-DEC-13", "BR-DEC-14",
  "BR-DEC-15", "BR-DEC-16", "BR-DEC-17", "BR-DEC-18", "BR-DEC-19", "BR-DEC-20",
  "BR-DEC-23", "BR-DEC-24", "BR-DEC-25", "BR-DEC-27", "BR-DEC-28",
  "BR-IC-10",
];

type Batch = "core" | "calc" | "vat" | "codes" | "none";
const KNOWN = new Set(RULE_IDS);
function batchOf(id: string): Batch {
  if (!KNOWN.has(id)) return "none";
  if (id === "BR-CO-09" || id.startsWith("BR-CL-")) return "codes";
  if (id.startsWith("BR-CO-") || id.startsWith("BR-DEC-")) return "calc";
  if (/^BR-(S|Z|E|AE|IC|G|O|IG|IP)-/.test(id)) return "vat";
  return "core";
}

function filesOf(dir: string): string[] {
  return readdirSync(join(ROOT, dir)).filter((f) => !f.startsWith("."));
}

const cases = loadOfficialCases();
const docs = loadOfficialDocuments();
const text = (b: Uint8Array) => new TextDecoder().decode(b);

describe("official EN 16931 unit cases", () => {
  it("holds 279 unit files", () => {
    const n = ["unit-ubl-invoice", "unit-ubl-creditnote", "unit-cii"].reduce((s, d) => s + filesOf(d).length, 0);
    expect(n).toBe(279);
    expect(new Set(cases.map((c) => c.set + "/" + c.file)).size).toBe(279);
  });

  it("holds 1,140 cases and 1,142 expectations", () => {
    expect(new Set(cases.map((c) => c.set + "/" + c.file + "#" + c.index)).size).toBe(1140);
    expect(cases.length).toBe(1142);
    const by = (k: string) => cases.filter((c) => c.expect === k).length;
    expect([by("success"), by("error"), by("warning")]).toEqual([568, 572, 2]);
  });

  it("names 201 distinct rule ids", () => {
    expect(new Set(cases.map((c) => c.ruleId)).size).toBe(201);
  });

  it("splits the expectations over the batches", () => {
    const n = (b: Batch) => cases.filter((c) => batchOf(c.ruleId) === b).length;
    expect([n("core"), n("calc"), n("vat"), n("codes"), n("none")]).toEqual([312, 153, 587, 52, 38]);
  });

  it("leaves 32 of the 223 business rules without a case", () => {
    expect(RULE_IDS.length).toBe(223);
    expect(new Set(RULE_IDS).size).toBe(223);
    const seen = new Set(cases.map((c) => c.ruleId));
    const missing = RULE_IDS.filter((id) => !seen.has(id));
    expect(missing).toEqual([...NO_CASE].sort());
    expect(NO_CASE.length).toBe(32);
  });

  it("gives every case an inner document that starts with a known root", () => {
    for (const c of cases) {
      const s = text(c.xml);
      expect(s.startsWith('<?xml version="1.0" encoding="UTF-8"?>'), c.file).toBe(true);
      const body = s.slice(s.indexOf("?>") + 2).trimStart();
      expect(body, c.file + "#" + c.index).toMatch(/^<(?:[\w-]+:)?(?:Invoice|CreditNote|CrossIndustryInvoice)[\s>]/);
    }
  });
});

describe("official EN 16931 whole documents", () => {
  it("holds 62 documents, 18 UBL examples, 15 CII examples and 29 UBL documents", () => {
    expect(docs.length).toBe(62);
    const n = (set: string) => docs.filter((d) => d.set === set).length;
    expect([n("examples-ubl"), n("examples-cii"), n("documents-ubl")]).toEqual([18, 15, 29]);
    expect(docs.filter((d) => d.syntax === "UBL").length).toBe(47);
    expect(docs.filter((d) => d.syntax === "CII").length).toBe(15);
  });

  it("starts every document with a known root", () => {
    for (const d of docs) {
      const s = text(d.xml).replace(/^\uFEFF/, "").replace(/<\?xml[^>]*\?>/, "").replace(/<!--[\s\S]*?-->/g, "").trimStart();
      expect(s, d.file).toMatch(/^<(?:[\w-]+:)?(?:Invoice|CreditNote|CrossIndustryInvoice)[\s>]/);
    }
  });
});

describe("official EN 16931 files as data", () => {
  it("holds no DOCTYPE and no entity declaration", () => {
    const dirs = readdirSync(ROOT, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
    let n = 0;
    for (const d of dirs) {
      for (const f of filesOf(d)) {
        const s = readFileSync(join(ROOT, d, f), "utf8");
        n++;
        expect(/<!DOCTYPE|<!ENTITY/i.test(s), d + "/" + f).toBe(false);
      }
    }
    expect(n).toBe(341);
  });
});
