import { describe, it, expect } from "vitest";
import { invoiceActions, type InvoiceFacts, type InvoiceViewer } from "./invoice-approval";

const STATUSES = ["PENDING", "MATCHED", "EXCEPTION", "APPROVED", "REJECTED", "VOIDED"] as const;
const ROLES = ["REQUESTER", "MANAGER", "FINANCE", "ADMIN"] as const;

/** The rule the invoice page held before it moved here, written out again. */
function today(f: InvoiceFacts, v: InvoiceViewer, closed: boolean) {
  const finance = v.role === "FINANCE" || v.role === "ADMIN";
  const nextRole = f.steps.find((s) => s.decidedById === null)?.role;
  const mayApprove = f.hasOrder || f.kind === "CREDIT_NOTE" ? finance : nextRole !== undefined && (v.role === nextRole || v.role === "ADMIN");
  return {
    canMatch: !closed && (f.status === "PENDING" || f.status === "EXCEPTION"),
    canApprove: !closed && f.status === "MATCHED" && mayApprove,
  };
}

describe("invoiceActions", () => {
  const shapes: Pick<InvoiceFacts, "kind" | "hasOrder" | "steps">[] = [
    { kind: "INVOICE", hasOrder: true, steps: [] },
    { kind: "CREDIT_NOTE", hasOrder: true, steps: [] },
    { kind: "CREDIT_NOTE", hasOrder: false, steps: [] },
    { kind: "INVOICE", hasOrder: false, steps: [{ role: "MANAGER", decidedById: null }, { role: "FINANCE", decidedById: null }] },
    { kind: "INVOICE", hasOrder: false, steps: [{ role: "MANAGER", decidedById: "u-2" }, { role: "FINANCE", decidedById: null }] },
    { kind: "INVOICE", hasOrder: false, steps: [{ role: "FINANCE", decidedById: "u-2" }] },
  ];
  const cases = STATUSES.flatMap((status) => ROLES.flatMap((role) => shapes.map((shape) => ({ status, role, shape }))));

  it.each(cases)("$status $role $shape.kind order=$shape.hasOrder", ({ status, role, shape }) => {
    const facts: InvoiceFacts = { ...shape, status, enteredById: "u-1", approvedById: null };
    const viewer: InvoiceViewer = { id: "u-1", role };
    expect(invoiceActions(facts, viewer)).toEqual(today(facts, viewer, status === "REJECTED" || status === "VOIDED"));
  });

  it("invoiceActions gives today's answer for every status and role", () => {
    for (const { status, role, shape } of cases) {
      const facts: InvoiceFacts = { ...shape, status, enteredById: null, approvedById: null };
      const viewer: InvoiceViewer = { id: "u-9", role };
      expect(invoiceActions(facts, viewer), `${status} ${role} ${JSON.stringify(shape)}`).toEqual(today(facts, viewer, status === "REJECTED" || status === "VOIDED"));
    }
  });

  it("offers nothing on a closed document, whatever the role", () => {
    for (const status of ["REJECTED", "VOIDED"] as const) {
      for (const role of ROLES) {
        const facts: InvoiceFacts = { kind: "INVOICE", status, hasOrder: false, enteredById: null, approvedById: null, steps: [{ role: "FINANCE", decidedById: null }] };
        expect(invoiceActions(facts, { id: "u-9", role })).toEqual({ canMatch: false, canApprove: false });
      }
    }
  });
});
