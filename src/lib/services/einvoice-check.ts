import { EInvoiceRefusal, MAX_EINVOICE_BYTES } from "@/domain/einvoice";
import { EInvoicePdfRefusal, MAX_PDF_BYTES } from "@/domain/einvoice-pdf";
import { validateEn16931 } from "@/domain/en16931/evaluate";
import type { StoredFinding } from "@/domain/en16931/rule-set-link";
import { EN16931_RULES } from "@/domain/en16931/rules";
import type { En16931Result } from "@/domain/en16931/result";
import { extractEInvoiceXml } from "@/lib/einvoice/pdf-embedded";
import { readEInvoiceXml } from "@/lib/einvoice/xml-tree";

/** What the attachment row keeps. Ids, levels, counts and line positions only: no text from the file, no sentences. */
export type StoredEInvoiceCheck = {
  v: 1;
  artefact: En16931Result["artefact"];
  syntax: En16931Result["syntax"];
  container: "XML" | "PDF";
  rulesRun: number;
  failed: { id: string; level: "fatal" | "warning"; count: number; lines?: number[] }[];
  structure: { foreignNamespaceElements: number; unreadElements: number };
};

const PDF_MAGIC = [0x25, 0x50, 0x44, 0x46, 0x2d]; // "%PDF-"

/** XML if the first byte after an optional BOM and white space is "<", PDF if the file starts with its header. */
function containerOf(bytes: Uint8Array): "XML" | "PDF" | null {
  if (PDF_MAGIC.every((b, i) => bytes[i] === b)) return bytes.length <= MAX_PDF_BYTES ? "PDF" : null;
  let i = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 3 : 0;
  while (i < bytes.length && [0x20, 0x09, 0x0a, 0x0d].includes(bytes[i])) i++;
  return bytes[i] === 0x3c && bytes.length <= MAX_EINVOICE_BYTES ? "XML" : null;
}

/** The summary of the rule check of one file, or null when the file is no readable e-invoice. Never throws. */
export function summariseEInvoice(content: Uint8Array): StoredEInvoiceCheck | null {
  const container = containerOf(content);
  if (!container) return null;
  try {
    const xml = container === "PDF" ? extractEInvoiceXml(content).xml : content;
    const result = validateEn16931(readEInvoiceXml(xml));
    return {
      v: 1,
      artefact: result.artefact,
      syntax: result.syntax,
      container,
      rulesRun: result.rulesRun,
      failed: result.failed.map((f) => ({ id: f.id, level: f.level, count: f.count, ...(f.lines ? { lines: f.lines } : {}) })),
      structure: { foreignNamespaceElements: result.structure.foreignNamespaceElements, unreadElements: result.structure.unreadElements },
    };
  } catch (error) {
    // A refusal is the expected answer for a file that is no e-invoice; anything else is a bug, logged by name only.
    if (!(error instanceof EInvoiceRefusal) && !(error instanceof EInvoicePdfRefusal)) {
      console.error("E-invoice check failed", error instanceof Error ? error.name : "Error");
    }
    return null;
  }
}

export type StoredEInvoiceCheckWithSentences = Omit<StoredEInvoiceCheck, "failed"> & { failed: StoredFinding[] };

/** Joins each sentence from the rule table by id. An id the table does not know keeps its id and level and gets none. */
export function joinSentences(
  check: StoredEInvoiceCheck,
  rules: { id: string; sentence: string }[] = EN16931_RULES,
): StoredEInvoiceCheckWithSentences {
  const sentences = new Map(rules.map((r) => [r.id, r.sentence]));
  return { ...check, failed: check.failed.map((f) => ({ ...f, ...(sentences.has(f.id) ? { sentence: sentences.get(f.id) } : {}) })) };
}
