import type { StoredFinding } from "@/domain/en16931/rule-set-link";
import { EN16931_RULES } from "@/domain/en16931/rules";
import { containerOf, type StoredEInvoiceCheck } from "@/lib/einvoice/read-summary";

export { summariseEInvoice, type StoredEInvoiceCheck } from "@/lib/einvoice/read-summary";

/** `summariseEInvoice` for an upload, read in the worker. Never throws: a file that could not be read
 *  in time, or at all, is stored with no check result. */
export async function summariseEInvoiceUpload(userId: string, content: Uint8Array): Promise<StoredEInvoiceCheck | null> {
  if (!containerOf(content)) return null;
  try {
    // Loaded here, not at the top: Playwright loads this file as CommonJS, which cannot parse the `import.meta` of the pool.
    const { readInWorker } = await import("@/lib/einvoice/read-pool");
    const read = await readInWorker(userId, content, "summary");
    return read.status === "done" ? read.value : null;
  } catch (error) {
    console.error("E-invoice check failed", error instanceof Error ? error.name : "Error");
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
