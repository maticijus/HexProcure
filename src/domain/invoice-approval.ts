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

export type StepRefusal = "WRONG_ROLE" | "ENTERED_BY_ACTOR" | "DECIDED_EARLIER_STEP";
export type StepDecision = { ok: true; step: number } | { ok: false; reason: StepRefusal };

/** Whether the viewer may approve the current step (the first undecided one) of an invoice without an order.
 *  `step` is the position in sequence order, which is the stored `sequence`. An ADMIN is bound by the two
 *  person rules like everyone else. An unknown creator skips the entered rule. */
export function stepDecision(facts: InvoiceFacts, viewer: InvoiceViewer): StepDecision {
  const step = facts.steps.findIndex((s) => s.decidedById === null);
  if (step < 0) return { ok: false, reason: "WRONG_ROLE" };
  if (viewer.role !== facts.steps[step].role && viewer.role !== "ADMIN") return { ok: false, reason: "WRONG_ROLE" };
  if (facts.enteredById !== null && facts.enteredById === viewer.id) return { ok: false, reason: "ENTERED_BY_ACTOR" };
  if (facts.steps.slice(0, step).some((s) => s.decidedById === viewer.id)) return { ok: false, reason: "DECIDED_EARLIER_STEP" };
  return { ok: true, step };
}

export type RejectDecision = { ok: true; step: number | null } | { ok: false; reason: "WRONG_ROLE" | "NOT_REJECTABLE" };

/** The role is checked before the state, for every kind of document. An invoice with an order and a credit
 *  note are rejected by FINANCE or ADMIN while they are PENDING, MATCHED or EXCEPTION; an invoice without
 *  an order in MATCHED by the role of its current step or an ADMIN. The person rules do not bind a reject. */
export function mayReject(facts: InvoiceFacts, viewer: InvoiceViewer): RejectDecision {
  const open = facts.status === "PENDING" || facts.status === "MATCHED" || facts.status === "EXCEPTION";
  if (facts.kind === "CREDIT_NOTE" || facts.hasOrder) {
    if (viewer.role !== "FINANCE" && viewer.role !== "ADMIN") return { ok: false, reason: "WRONG_ROLE" };
    return open ? { ok: true, step: null } : { ok: false, reason: "NOT_REJECTABLE" };
  }
  const step = facts.steps.findIndex((s) => s.decidedById === null);
  if (viewer.role !== "ADMIN" && (step < 0 || viewer.role !== facts.steps[step].role)) return { ok: false, reason: "WRONG_ROLE" };
  if (facts.status !== "MATCHED" || step < 0) return { ok: false, reason: "NOT_REJECTABLE" };
  return { ok: true, step };
}

export interface InvoiceActions {
  canMatch: boolean;
  canApprove: boolean;
  canReject: boolean;
  /** Set when the viewer holds the role of the step and a person rule is what refuses the approve. */
  approveBlockedBy: "ENTERED_BY_ACTOR" | "DECIDED_EARLIER_STEP" | null;
}

/** What the invoice page offers a viewer. An invoice with an order and a credit note are approved by
 *  FINANCE or ADMIN who did not enter them; an invoice without an order by the role of its next step (ADMIN covers every step),
 *  who is not the person who entered it nor a person who decided an earlier step.
 *  A rejected or voided document offers nothing. */
export function invoiceActions(facts: InvoiceFacts, viewer: InvoiceViewer): InvoiceActions {
  const finance = viewer.role === "FINANCE" || viewer.role === "ADMIN";
  const canMatch = facts.status === "PENDING" || facts.status === "EXCEPTION";
  const canReject = mayReject(facts, viewer).ok;
  if (facts.hasOrder || facts.kind === "CREDIT_NOTE") {
    const matched = facts.status === "MATCHED";
    const entered = finance && facts.enteredById !== null && facts.enteredById === viewer.id;
    return {
      canMatch,
      canApprove: matched && finance && !entered,
      canReject,
      approveBlockedBy: matched && entered ? "ENTERED_BY_ACTOR" : null,
    };
  }
  const decision = stepDecision(facts, viewer);
  const matched = facts.status === "MATCHED";
  return {
    canMatch,
    canApprove: matched && decision.ok,
    canReject,
    approveBlockedBy: matched && !decision.ok && decision.reason !== "WRONG_ROLE" ? decision.reason : null,
  };
}
