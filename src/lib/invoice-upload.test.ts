import { describe, expect, it } from "vitest";
import { MAX_EINVOICE_BYTES } from "@/domain/einvoice";
import { MAX_PDF_BYTES, PDF_REFUSALS } from "@/domain/einvoice-pdf";
import { einvoiceContainer, einvoiceFileProblem, einvoiceFileProblemText, einvoiceMaxBytes } from "./invoice-upload";

const file = (name: string, type: string, size = 100) => ({ name, type, size });

describe("einvoiceFileProblem", () => {
  it("takes an XML or a PDF by type or by ending", () => {
    for (const f of [
      file("a.xml", ""),
      file("a.bin", "text/xml"),
      file("a.bin", "application/xml"),
      file("a.PDF", ""),
      file("a.bin", "application/pdf"),
    ]) {
      expect(einvoiceFileProblem(f)).toBeNull();
    }
  });

  it("refuses another type and ending", () => {
    expect(einvoiceFileProblem(file("a.png", "image/png"))?.code).toBe("INVALID_FILE_TYPE");
    expect(einvoiceFileProblem(file("a", ""))?.code).toBe("INVALID_FILE_TYPE");
  });

  it("applies the size limit of each container", () => {
    expect(einvoiceFileProblem(file("a.xml", "", MAX_EINVOICE_BYTES))).toBeNull();
    expect(einvoiceFileProblem(file("a.xml", "", MAX_EINVOICE_BYTES + 1))?.code).toBe("FILE_TOO_LARGE");
    expect(einvoiceFileProblem(file("a.pdf", "", MAX_PDF_BYTES))).toBeNull();
    expect(einvoiceFileProblem(file("a.pdf", "", MAX_PDF_BYTES + 1))?.code).toBe("FILE_TOO_LARGE");
    expect(einvoiceFileProblem(file("a.pdf", "", MAX_EINVOICE_BYTES + 1))).toBeNull();
  });

  it("shows the PDF sentence of the catalog for a PDF over its cap", () => {
    const problem = einvoiceFileProblem(file("a.pdf", "", MAX_PDF_BYTES + 1));
    expect(problem && einvoiceFileProblemText(problem)).toBe(PDF_REFUSALS.PDF_TOO_LARGE);
  });
});

describe("einvoiceContainer", () => {
  it("is told by the first bytes alone", () => {
    expect(einvoiceContainer(new TextEncoder().encode("%PDF-1.7"))).toBe("PDF");
    expect(einvoiceContainer(new TextEncoder().encode("<?xml"))).toBe("XML");
    expect(einvoiceContainer(new TextEncoder().encode(" %PDF-"))).toBe("XML");
    expect(einvoiceContainer(new Uint8Array(0))).toBe("XML");
  });

  it("has a byte cap for each", () => {
    expect(einvoiceMaxBytes("XML")).toBe(MAX_EINVOICE_BYTES);
    expect(einvoiceMaxBytes("PDF")).toBe(MAX_PDF_BYTES);
  });
});
