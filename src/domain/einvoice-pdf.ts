// Refusals and limits of the reader for an XML invoice file embedded in a PDF.
// Pure data: no I/O. The reader itself is src/lib/einvoice/pdf-embedded.ts.

export const MAX_PDF_BYTES = 10 * 1024 * 1024;
export const MAX_PDF_XML_BYTES = 5 * 1024 * 1024;
export const MAX_PDF_INFLATED_TOTAL_BYTES = 16 * 1024 * 1024;
export const MAX_PDF_INFLATE_RATIO = 200;
export const MAX_PDF_OBJECTS = 50_000;
export const MAX_PDF_NESTING = 16;
export const MAX_PDF_REF_CHAIN = 16;
export const MAX_PDF_NAME_TREE_DEPTH = 8;
export const MAX_PDF_NAME_TREE_NODES = 256;
export const MAX_PDF_EMBEDDED_FILES = 32;
export const MAX_PDF_OBJECT_STREAMS = 64;
export const MAX_PDF_SECTIONS = 32;
// Own limits beyond the plan: one token, and per file all values parsed, all subsections and all bytes scanned.
// The values cap also bounds memory: an empty dictionary or string costs about 250 bytes of heap.
export const MAX_PDF_TOKEN_BYTES = 64 * 1024;
export const MAX_PDF_VALUES = 100_000;
export const MAX_PDF_SUBSECTIONS = 5_000;
export const MAX_PDF_SCAN_BYTES = 16 * 1024 * 1024;

export const KNOWN_EINVOICE_NAMES = ["factur-x.xml", "zugferd-invoice.xml", "xrechnung.xml"] as const;

export const PDF_REFUSALS = {
  PDF_NOT_A_PDF: "The file is not a PDF.",
  PDF_TOO_LARGE: "The PDF is larger than 10 MiB.",
  PDF_ENCRYPTED: "The PDF is encrypted. Encrypted PDFs are not read.",
  PDF_DAMAGED: "The PDF is damaged or its structure cannot be read.",
  PDF_UNSUPPORTED: "The PDF uses a stream encoding that is not read.",
  PDF_LIMIT: "The PDF is larger or more complex than the reader accepts.",
  PDF_NO_EINVOICE:
    "The PDF has no attached invoice file named factur-x.xml, zugferd-invoice.xml or xrechnung.xml. A PDF without one can go through the invoice file field of the same page (the OCR intake).",
  PDF_SEVERAL_EINVOICES: "The PDF has more than one attached invoice file with a known name, so none is picked.",
} as const;

export type EInvoicePdfRule = keyof typeof PDF_REFUSALS;
export const PDF_EINVOICE_RULES = Object.keys(PDF_REFUSALS) as EInvoicePdfRule[];

/** `cause` is set only when the reader turned an error it did not raise on purpose into PDF_DAMAGED. */
export class EInvoicePdfRefusal extends Error {
  constructor(
    readonly rule: EInvoicePdfRule,
    options?: { cause?: unknown },
  ) {
    super(PDF_REFUSALS[rule], options);
    this.name = "EInvoicePdfRefusal";
  }
}
