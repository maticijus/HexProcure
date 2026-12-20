import { MAX_EINVOICE_BYTES } from "@/domain/einvoice";
import { MAX_PDF_BYTES, PDF_REFUSALS } from "@/domain/einvoice-pdf";
import { t } from "@/lib/i18n";

export const MAX_INVOICE_FILE_BYTES = 10 * 1024 * 1024;
export const INVOICE_FILE_TYPES = ["application/pdf", "image/png", "image/jpeg"];

export interface InvoiceFileProblem {
  /** Lets the browser pick its translation; the API reports VALIDATION. */
  code: "INVALID_FILE_TYPE" | "FILE_TOO_LARGE";
  /** English, stable: what the API returns as the VALIDATION message. The browser shows invoiceFileProblemText instead. */
  message: string;
}

export function invoiceFileProblem(file: { size: number; type: string }): InvoiceFileProblem | null {
  if (!INVOICE_FILE_TYPES.includes(file.type)) {
    return { code: "INVALID_FILE_TYPE", message: "Invoice file must be a PDF, PNG or JPEG" };
  }
  if (file.size > MAX_INVOICE_FILE_BYTES) {
    return { code: "FILE_TOO_LARGE", message: "Invoice file must be 10 MB or smaller" };
  }
  return null;
}

/** Browser-side text for a problem, from its code. */
export function invoiceFileProblemText(problem: InvoiceFileProblem): string {
  return t(problem.code === "INVALID_FILE_TYPE" ? "invoices.file_type_problem" : "invoices.file_size_problem");
}

export type EInvoiceContainer = "XML" | "PDF";

/** The bytes decide: `%PDF-` at byte 0 is a PDF. The declared type and the name never do. */
export function einvoiceContainer(head: Uint8Array): EInvoiceContainer {
  return [..."%PDF-"].every((c, i) => head[i] === c.charCodeAt(0)) ? "PDF" : "XML";
}

export const einvoiceMaxBytes = (container: EInvoiceContainer) => (container === "PDF" ? MAX_PDF_BYTES : MAX_EINVOICE_BYTES);

/** Browser-side pre-check. An e-invoice is told by its type or its name: browsers often leave the type of an .xml file empty. */
export function einvoiceFileProblem(file: { size: number; type: string; name: string }): InvoiceFileProblem | null {
  const name = file.name.toLowerCase();
  const pdf = file.type === "application/pdf" || name.endsWith(".pdf");
  const xml = file.type === "application/xml" || file.type === "text/xml" || name.endsWith(".xml");
  if (!pdf && !xml) return { code: "INVALID_FILE_TYPE", message: "The file must be an XML or PDF e-invoice" };
  if (file.size > einvoiceMaxBytes(pdf ? "PDF" : "XML")) {
    return { code: "FILE_TOO_LARGE", message: pdf ? PDF_REFUSALS.PDF_TOO_LARGE : "The file is larger than 5 MiB." };
  }
  return null;
}

export function einvoiceFileProblemText(problem: InvoiceFileProblem): string {
  if (problem.code === "INVALID_FILE_TYPE") return t("invoices.einvoice_file_type_any");
  // A PDF over its cap gets the PDF sentence the route answers too.
  if (problem.message === PDF_REFUSALS.PDF_TOO_LARGE) return t("invoices.einvoice_refusal_PDF_TOO_LARGE");
  return t("invoices.einvoice_file_size_any");
}
