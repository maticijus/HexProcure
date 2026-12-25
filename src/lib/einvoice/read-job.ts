import { EInvoiceRefusal, mapEInvoice, type EInvoiceDraft, type EInvoiceField, type EInvoiceRule } from "@/domain/einvoice";
import { EInvoicePdfRefusal } from "@/domain/einvoice-pdf";
import { validateEn16931 } from "@/domain/en16931/evaluate";
import type { En16931Result } from "@/domain/en16931/result";
import { einvoiceContainer, type EInvoiceContainer } from "@/lib/invoice-upload";
import { extractEInvoiceXml } from "./pdf-embedded";
import { summariseEInvoice, type StoredEInvoiceCheck } from "./read-summary";
import { readEInvoiceXml } from "./xml-tree";

/** Plain data only: the result crosses a thread, where a class instance loses its class. */
export type ImportRead =
  | { ok: true; container: EInvoiceContainer; attachmentName: string | null; validation: En16931Result; draft: EInvoiceDraft }
  | { ok: false; kind: "XML"; rule: EInvoiceRule; field?: EInvoiceField; validation?: En16931Result }
  | { ok: false; kind: "PDF"; rule: EInvoicePdfRefusal["rule"]; cause?: string }
  | { ok: false; kind: "ERROR"; name: string };

export type ReadResults = { import: ImportRead; summary: StoredEInvoiceCheck | null };
export type ReadMode = keyof ReadResults;

const nameOf = (error: unknown) => (error instanceof Error ? error.name : "Error");

function readForImport(bytes: Uint8Array): ImportRead {
  let validation: En16931Result | undefined;
  try {
    const container = einvoiceContainer(bytes);
    const extracted = container === "PDF" ? extractEInvoiceXml(bytes) : null;
    const tree = readEInvoiceXml(extracted?.xml ?? bytes);
    validation = validateEn16931(tree);
    const draft = mapEInvoice(tree);
    return { ok: true, container, attachmentName: extracted?.name ?? null, validation, draft };
  } catch (error) {
    if (error instanceof EInvoiceRefusal) return { ok: false, kind: "XML", rule: error.rule, field: error.field, validation };
    if (error instanceof EInvoicePdfRefusal) {
      return { ok: false, kind: "PDF", rule: error.rule, ...(error.cause ? { cause: nameOf(error.cause) } : {}) };
    }
    return { ok: false, kind: "ERROR", name: nameOf(error) };
  }
}

export function runReadJob<M extends ReadMode>(bytes: Uint8Array, mode: M): ReadResults[M] {
  return (mode === "import" ? readForImport(bytes) : summariseEInvoice(bytes)) as ReadResults[M];
}
