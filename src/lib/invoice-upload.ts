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
