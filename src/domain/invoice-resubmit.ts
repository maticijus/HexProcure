import type { InvoiceFacts, InvoiceViewer } from "./invoice-approval";

/** Only the person who entered a rejected invoice may edit and resubmit it. A credit note in REJECTED, a
 *  VOIDED document and an unknown creator stay final; no role, ADMIN included, replaces the person. */
export function mayResubmit(facts: Pick<InvoiceFacts, "kind" | "status" | "enteredById">, viewer: InvoiceViewer): boolean {
  return facts.kind === "INVOICE" && facts.status === "REJECTED" && facts.enteredById !== null && facts.enteredById === viewer.id;
}
