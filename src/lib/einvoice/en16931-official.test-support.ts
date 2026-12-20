// Reader of the official EN 16931 test files (test data, third party licence: see
// __fixtures__/en16931/README.md). Plain text slicing on purpose: the wrapper is trusted test data
// and the inner document goes to the real reader in later lanes.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(__dirname, "__fixtures__", "en16931");
const DECLARATION = '<?xml version="1.0" encoding="UTF-8"?>\n';
const enc = new TextEncoder();

export type OfficialCase = {
  set: "ubl-invoice" | "ubl-creditnote" | "cii";
  file: string;
  index: number;
  ruleId: string;
  expect: "success" | "error" | "warning";
  xml: Uint8Array;
};

export type OfficialDocument = {
  set: "examples-ubl" | "examples-cii" | "documents-ubl";
  file: string;
  syntax: "UBL" | "CII";
  xml: Uint8Array;
};

const UNIT_SETS = [
  ["unit-ubl-invoice", "ubl-invoice"],
  ["unit-ubl-creditnote", "ubl-creditnote"],
  ["unit-cii", "cii"],
] as const;

const DOCUMENT_SETS = [
  ["examples-ubl", "UBL"],
  ["examples-cii", "CII"],
  ["documents-ubl", "UBL"],
] as const;

function xmlFiles(dir: string): string[] {
  return readdirSync(join(ROOT, dir))
    .filter((f) => /\.xml$/i.test(f))
    .sort();
}

export function loadOfficialCases(): OfficialCase[] {
  const out: OfficialCase[] = [];
  for (const [dir, set] of UNIT_SETS) {
    for (const file of xmlFiles(dir)) {
      const text = readFileSync(join(ROOT, dir, file), "utf8");
      let index = 0;
      for (const m of text.matchAll(/<test(?:\s[^>]*)?>([\s\S]*?)<\/test>/g)) {
        const block = m[1];
        const end = block.indexOf("</assert>");
        const head = block.slice(0, end);
        const xml = enc.encode(DECLARATION + block.slice(end + "</assert>".length).trim());
        for (const e of head.matchAll(/<(success|error|warning)(?:\s[^>]*)?>\s*([^<\s]+)\s*<\/\1>/g)) {
          out.push({ set, file, index, ruleId: e[2], expect: e[1] as OfficialCase["expect"], xml });
        }
        index++;
      }
    }
  }
  return out;
}

export function loadOfficialDocuments(): OfficialDocument[] {
  const out: OfficialDocument[] = [];
  for (const [dir, syntax] of DOCUMENT_SETS) {
    for (const file of xmlFiles(dir)) {
      out.push({ set: dir, file, syntax, xml: new Uint8Array(readFileSync(join(ROOT, dir, file))) });
    }
  }
  return out;
}
