import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { joinSentences, summariseEInvoice } from "./einvoice-check";

const fixture = (...p: string[]) => new Uint8Array(readFileSync(path.join(__dirname, "../einvoice/__fixtures__", ...p)));

describe("summariseEInvoice", () => {
  it("returns the stored summary of an XML file, without text from the file", () => {
    const summary = summariseEInvoice(fixture("ubl-invoice.xml"));
    expect(summary).toMatchObject({ v: 1, artefact: "1.3.17", syntax: "UBL", container: "XML" });
    expect(typeof summary?.rulesRun).toBe("number");
    expect(Array.isArray(summary?.failed)).toBe(true);
    expect(Object.keys(summary!.structure).sort()).toEqual(["foreignNamespaceElements", "unreadElements"]);
    expect(Object.keys(summary!).sort()).toEqual(["artefact", "container", "failed", "rulesRun", "structure", "syntax", "v"]);
  });

  it("reads a CII file as CII", () => {
    expect(summariseEInvoice(fixture("cii-invoice.xml"))).toMatchObject({ syntax: "CII", container: "XML" });
  });

  it("reads the XML inside a PDF and says so", () => {
    expect(summariseEInvoice(fixture("pdf", "cii-classic.pdf"))).toMatchObject({ syntax: "CII", container: "PDF" });
  });

  it.each(["doctype.xml", "billion-laughs.xml", "external-entity-file.xml", "deep.xml", "attribute-flood.xml"])("returns null for the attack file %s", (name) => {
    expect(summariseEInvoice(fixture("attacks", name))).toBeNull();
  });

  it("returns null for a PDF without an attached invoice, a broken PDF and bytes that are neither", () => {
    expect(summariseEInvoice(fixture("pdf", "attacks", "no-attachment.pdf"))).toBeNull();
    expect(summariseEInvoice(fixture("pdf", "attacks", "xml-doctype.pdf"))).toBeNull();
    expect(summariseEInvoice(fixture("pdf", "attacks", "inflate-bomb.pdf"))).toBeNull();
    expect(summariseEInvoice(new TextEncoder().encode("%PDF-1.4 broken"))).toBeNull();
    expect(summariseEInvoice(new Uint8Array([0, 1, 2, 3]))).toBeNull();
    expect(summariseEInvoice(new Uint8Array())).toBeNull();
  });

  it("returns null above the limit of the container", () => {
    expect(summariseEInvoice(new Uint8Array(5 * 1024 * 1024 + 1).fill(0x3c))).toBeNull();
  });
});

describe("joinSentences", () => {
  const rules = [{ id: "BR-02", sentence: "A sentence." }];
  const stored = { v: 1, artefact: "1.3.17", syntax: "UBL", container: "XML", rulesRun: 3, structure: { foreignNamespaceElements: 0, unreadElements: 0 } } as const;

  it("joins a sentence by id; an id the table does not know keeps id and level and gets none", () => {
    const joined = joinSentences({ ...stored, failed: [{ id: "BR-02", level: "fatal", count: 1 }, { id: "ZZ-99", level: "warning", count: 2, lines: [3] }] }, rules);
    expect(joined.failed).toEqual([
      { id: "BR-02", level: "fatal", count: 1, sentence: "A sentence." },
      { id: "ZZ-99", level: "warning", count: 2, lines: [3] },
    ]);
  });
});
