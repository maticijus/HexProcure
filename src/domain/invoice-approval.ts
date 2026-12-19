export type InvoiceStatusValue = "PENDING" | "MATCHED" | "EXCEPTION" | "APPROVED" | "REJECTED" | "VOIDED";

export interface InvoiceFacts {
  kind: "INVOICE" | "CREDIT_NOTE";
  status: InvoiceStatusValue;
  hasOrder: boolean;
  enteredById: string | null;
  approvedById: string | null;
  /** In sequence order. A step with no `decidedById` is still waiting. */
  steps: readonly { role: string; decidedById: string | null }[];
}

export interface InvoiceViewer {
  id: string;
  role: string;
}

export interface InvoiceActions {
  canMatch: boolean;
  canApprove: boolean;
}

/** What the invoice page offers a viewer. An invoice with an order and a credit note are approved by
 *  FINANCE or ADMIN; an invoice without an order by the role of its next step (ADMIN covers every step).
 *  A rejected or voided document offers nothing. */
export function invoiceActions(facts: InvoiceFacts, viewer: InvoiceViewer): InvoiceActions {
  const finance = viewer.role === "FINANCE" || viewer.role === "ADMIN";
  const nextRole = facts.steps.find((s) => s.decidedById === null)?.role;
  const mayApprove =
    facts.hasOrder || facts.kind === "CREDIT_NOTE"
      ? finance
      : nextRole !== undefined && (viewer.role === nextRole || viewer.role === "ADMIN");
  return {
    canMatch: facts.status === "PENDING" || facts.status === "EXCEPTION",
    canApprove: facts.status === "MATCHED" && mayApprove,
  };
}
