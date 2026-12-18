import { MAX_EINVOICE_BYTES } from "@/domain/einvoice";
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

/** An e-invoice is told by its type or its name: browsers often leave the type of an .xml file empty. */
export function einvoiceFileProblem(file: { size: number; type: string; name: string }): InvoiceFileProblem | null {
  const xml = file.type === "application/xml" || file.type === "text/xml" || file.name.toLowerCase().endsWith(".xml");
  if (file.size > MAX_EINVOICE_BYTES) return { code: "FILE_TOO_LARGE", message: "The file is larger than 5 MiB." };
  if (!xml) return { code: "INVALID_FILE_TYPE", message: "The file must be an XML e-invoice" };
  return null;
}

export function einvoiceFileProblemText(problem: InvoiceFileProblem): string {
  return t(problem.code === "INVALID_FILE_TYPE" ? "invoices.einvoice_file_type" : "invoices.einvoice_file_size");
}
