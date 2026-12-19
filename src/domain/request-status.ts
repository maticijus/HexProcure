import { LEGACY_FULL_SCOPE } from "./scopes";

export type NextAction =
  | "SUBMIT"
  | "WAIT_FOR_APPROVAL"
  | "PLACE_ORDER"
  | "RECEIVE_GOODS"
  | "WAIT_FOR_INVOICE"
  | "RESOLVE_INVOICE_EXCEPTION"
  | "DONE"
  | "REJECTED"
  | "CANCELLED";

export interface StatusFacts {
  requisitionStatus: "DRAFT" | "SUBMITTED" | "APPROVED" | "REJECTED" | "ORDERED" | "CANCELLED";
  /** The live (not cancelled) purchase order, if any. OPEN means goods or services are still outstanding. */
  purchaseOrder: { status: "OPEN" | "CLOSED" } | null;
  invoiceStatuses: readonly ("PENDING" | "MATCHED" | "EXCEPTION" | "APPROVED" | "REJECTED" | "VOIDED")[];
}

/** The single next step that moves a request forward. WAIT_FOR_APPROVAL also covers an
 *  invoice that finance has not approved yet; PLACE_ORDER is an approved requisition
 *  nobody has turned into a purchase order. */
export function nextAction(facts: StatusFacts): NextAction {
  switch (facts.requisitionStatus) {
    case "DRAFT":
      return "SUBMIT";
    case "SUBMITTED":
      return "WAIT_FOR_APPROVAL";
    case "REJECTED":
      return "REJECTED";
    case "CANCELLED":
      return "CANCELLED";
    case "APPROVED":
      return "PLACE_ORDER";
    case "ORDERED":
      return orderedAction(facts);
  }
}

function orderedAction({ purchaseOrder: po, invoiceStatuses: all }: StatusFacts): NextAction {
  if (!po) return "PLACE_ORDER";
  // A rejected or voided invoice is closed for good: it neither holds the request nor counts as an invoice.
  const invoiceStatuses = all.filter((s) => s !== "REJECTED" && s !== "VOIDED");
  if (invoiceStatuses.includes("EXCEPTION")) return "RESOLVE_INVOICE_EXCEPTION";
  if (po.status === "OPEN") return "RECEIVE_GOODS";
  if (invoiceStatuses.length === 0) return "WAIT_FOR_INVOICE";
  return invoiceStatuses.every((s) => s === "APPROVED") ? "DONE" : "WAIT_FOR_APPROVAL";
}

export interface ApprovalStepFacts {
  sequence: number;
  approverRole: string;
  decision: string | null;
  decidedAt: Date | null;
}

/** Approval steps run in sequence: the first undecided one is the one blocking the request,
 *  waiting since submission (first step) or since the previous step was decided. */
export function currentApproval(steps: readonly ApprovalStepFacts[], submittedAt: Date) {
  const ordered = [...steps].sort((a, b) => a.sequence - b.sequence);
  const index = ordered.findIndex((s) => s.decision === null);
  if (index < 0) return null;
  const previous = ordered[index - 1]?.decidedAt ?? submittedAt;
  return { approverRole: ordered[index].approverRole, sequence: ordered[index].sequence, since: previous };
}

export interface StatusAccess {
  purchaseOrders: boolean;
  invoices: boolean;
  budgetAmounts: boolean;
}

/** What the status answer may show its caller. `scopes` is null for a session user, who keeps
 *  the same open reads as the detail pages. A scoped token sees purchase orders and receipts
 *  only with purchase-orders:read, invoices only with invoices:read, and never budget figures
 *  (budgets are closed to scoped tokens); legacy:full behaves as before scopes existed. */
export function statusAccess(scopes: readonly string[] | null): StatusAccess {
  if (scopes === null || scopes.includes(LEGACY_FULL_SCOPE)) return { purchaseOrders: true, invoices: true, budgetAmounts: true };
  return { purchaseOrders: scopes.includes("purchase-orders:read"), invoices: scopes.includes("invoices:read"), budgetAmounts: false };
}
