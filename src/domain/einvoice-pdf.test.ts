import { describe, expect, it } from "vitest";
import {
  EInvoicePdfRefusal,
  KNOWN_EINVOICE_NAMES,
  MAX_PDF_BYTES,
  MAX_PDF_EMBEDDED_FILES,
  MAX_PDF_INFLATE_RATIO,
  MAX_PDF_INFLATED_TOTAL_BYTES,
  MAX_PDF_NAME_TREE_DEPTH,
  MAX_PDF_NAME_TREE_NODES,
  MAX_PDF_NESTING,
  MAX_PDF_OBJECTS,
  MAX_PDF_OBJECT_STREAMS,
  MAX_PDF_REF_CHAIN,
  MAX_PDF_SCAN_BYTES,
  MAX_PDF_SECTIONS,
  MAX_PDF_SUBSECTIONS,
  MAX_PDF_TOKEN_BYTES,
  MAX_PDF_VALUES,
  MAX_PDF_XML_BYTES,
  PDF_EINVOICE_RULES,
  PDF_REFUSALS,
} from "./einvoice-pdf";

describe("PDF refusal rules", () => {
  it("lists the eight rules in a fixed order", () => {
    expect(PDF_EINVOICE_RULES).toEqual([
      "PDF_NOT_A_PDF",
      "PDF_TOO_LARGE",
      "PDF_ENCRYPTED",
      "PDF_DAMAGED",
      "PDF_UNSUPPORTED",
      "PDF_LIMIT",
      "PDF_NO_EINVOICE",
      "PDF_SEVERAL_EINVOICES",
    ]);
  });

  it("has the fixed English sentence for each rule", () => {
    expect(PDF_REFUSALS).toEqual({
      PDF_NOT_A_PDF: "The file is not a PDF.",
      PDF_TOO_LARGE: "The PDF is larger than 10 MiB.",
      PDF_ENCRYPTED: "The PDF is encrypted. Encrypted PDFs are not read.",
      PDF_DAMAGED: "The PDF is damaged or its structure cannot be read.",
      PDF_UNSUPPORTED: "The PDF uses a stream encoding that is not read.",
      PDF_LIMIT: "The PDF is larger or more complex than the reader accepts.",
      PDF_NO_EINVOICE:
        "The PDF has no attached invoice file named factur-x.xml, zugferd-invoice.xml or xrechnung.xml. A PDF without one can go through the invoice file field of the same page (the OCR intake).",
      PDF_SEVERAL_EINVOICES: "The PDF has more than one attached invoice file with a known name, so none is picked.",
    });
  });

  it("builds a refusal that carries its rule and sentence", () => {
    const refusal = new EInvoicePdfRefusal("PDF_LIMIT");
    expect(refusal).toBeInstanceOf(Error);
    expect(refusal.rule).toBe("PDF_LIMIT");
    expect(refusal.name).toBe("EInvoicePdfRefusal");
    expect(refusal.message).toBe(PDF_REFUSALS.PDF_LIMIT);
    expect(refusal.cause).toBeUndefined();
  });

  it("carries the error the reader did not raise on purpose as its cause, with the fixed sentence", () => {
    const original = new RangeError("Maximum call stack size exceeded");
    const refusal = new EInvoicePdfRefusal("PDF_DAMAGED", { cause: original });
    expect(refusal.rule).toBe("PDF_DAMAGED");
    expect(refusal.message).toBe(PDF_REFUSALS.PDF_DAMAGED);
    expect(refusal.cause).toBe(original);
  });

  it("names the three attachment files in the PDF_NO_EINVOICE sentence", () => {
    for (const name of KNOWN_EINVOICE_NAMES) expect(PDF_REFUSALS.PDF_NO_EINVOICE).toContain(name);
    expect(PDF_REFUSALS.PDF_NO_EINVOICE).toContain("invoice file field of the same page");
  });

  it("states no sentence about what a format or a law requires", () => {
    for (const sentence of Object.values(PDF_REFUSALS)) {
      expect(sentence).not.toMatch(/must|require|mandat|law|complian|certif|guarantee/i);
      expect(sentence).not.toContain("\u2014");
    }
  });
});

describe("PDF limits and names", () => {
  it("exports the limits of the plan", () => {
    expect(MAX_PDF_BYTES).toBe(10 * 1024 * 1024);
    expect(MAX_PDF_XML_BYTES).toBe(5 * 1024 * 1024);
    expect(MAX_PDF_INFLATED_TOTAL_BYTES).toBe(16 * 1024 * 1024);
    expect(MAX_PDF_INFLATE_RATIO).toBe(200);
    expect(MAX_PDF_OBJECTS).toBe(50_000);
    expect(MAX_PDF_NESTING).toBe(16);
    expect(MAX_PDF_REF_CHAIN).toBe(16);
    expect(MAX_PDF_NAME_TREE_DEPTH).toBe(8);
    expect(MAX_PDF_NAME_TREE_NODES).toBe(256);
    expect(MAX_PDF_EMBEDDED_FILES).toBe(32);
    expect(MAX_PDF_OBJECT_STREAMS).toBe(64);
    expect(MAX_PDF_SECTIONS).toBe(32);
  });

  it("exports the own limits of the reader, the values per file low enough to bound the memory of empty containers", () => {
    expect(MAX_PDF_TOKEN_BYTES).toBe(64 * 1024);
    expect(MAX_PDF_VALUES).toBe(100_000);
    expect(MAX_PDF_SUBSECTIONS).toBe(5_000);
    expect(MAX_PDF_SCAN_BYTES).toBe(16 * 1024 * 1024);
  });

  it("knows exactly three attachment names", () => {
    expect([...KNOWN_EINVOICE_NAMES]).toEqual(["factur-x.xml", "zugferd-invoice.xml", "xrechnung.xml"]);
  });
});
