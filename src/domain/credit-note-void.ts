import type { InvoiceFacts, InvoiceViewer } from "./invoice-approval";

export type VoidFacts = Pick<InvoiceFacts, "kind" | "status" | "approvedById">;

export type VoidRefusal = "WRONG_ROLE" | "NOT_A_CREDIT_NOTE" | "NOT_APPROVED" | "APPROVER";

/** Why this viewer may not void this document, or null. A note with no recorded approver skips the person rule. */
export function voidRefusal(facts: VoidFacts, viewer: InvoiceViewer): VoidRefusal | null {
  if (viewer.role !== "FINANCE" && viewer.role !== "ADMIN") return "WRONG_ROLE";
  if (facts.kind !== "CREDIT_NOTE") return "NOT_A_CREDIT_NOTE";
  if (facts.status !== "APPROVED") return "NOT_APPROVED";
  if (facts.approvedById !== null && facts.approvedById === viewer.id) return "APPROVER";
  return null;
}

export const mayVoid = (facts: VoidFacts, viewer: InvoiceViewer) => voidRefusal(facts, viewer) === null;

export interface VoidCapacityLine {
  poLineId: string;
  kind: "GOODS" | "SERVICE";
  /** Quantity (goods) or amount (service) invoiced on this order line without the note. */
  invoiced: number;
  ordered: number;
  /** Received quantity (goods) or accepted amount (service). */
  limit: number;
}

/** The order lines that would stand over a cap of matching.ts once the note stops counting. */
export function voidCapacityProblems(lines: readonly VoidCapacityLine[]) {
  return lines
    .map((l) => ({ poLineId: l.poLineId, invoiced: l.invoiced, allowed: Math.min(l.ordered, l.limit) }))
    .filter((l) => l.invoiced > l.allowed);
}
