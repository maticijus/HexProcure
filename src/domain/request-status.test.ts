import { describe, it, expect } from "vitest";
import { currentApproval, nextAction, statusAccess, type StatusFacts } from "./request-status";

const base: StatusFacts = { requisitionStatus: "DRAFT", purchaseOrder: null, invoiceStatuses: [] };
const po = (over: Partial<NonNullable<StatusFacts["purchaseOrder"]>> = {}) => ({ status: "OPEN" as const, ...over });

describe("nextAction", () => {
  it("the next action of a cancelled requisition is CANCELLED", () => {
    expect(nextAction({ ...base, requisitionStatus: "CANCELLED" })).toBe("CANCELLED");
  });

  it.each<[string, StatusFacts, string]>([
    ["draft", base, "SUBMIT"],
    ["submitted", { ...base, requisitionStatus: "SUBMITTED" }, "WAIT_FOR_APPROVAL"],
    ["rejected", { ...base, requisitionStatus: "REJECTED" }, "REJECTED"],
    ["approved, no PO yet", { ...base, requisitionStatus: "APPROVED" }, "PLACE_ORDER"],
    ["ordered, goods outstanding", { ...base, requisitionStatus: "ORDERED", purchaseOrder: po() }, "RECEIVE_GOODS"],
    ["fully received, no invoice", { ...base, requisitionStatus: "ORDERED", purchaseOrder: po({ status: "CLOSED" }) }, "WAIT_FOR_INVOICE"],
    ["invoice exception beats receiving", { ...base, requisitionStatus: "ORDERED", purchaseOrder: po(), invoiceStatuses: ["EXCEPTION"] }, "RESOLVE_INVOICE_EXCEPTION"],
    ["invoice awaiting finance", { ...base, requisitionStatus: "ORDERED", purchaseOrder: po({ status: "CLOSED" }), invoiceStatuses: ["MATCHED"] }, "WAIT_FOR_APPROVAL"],
    ["invoice pending match", { ...base, requisitionStatus: "ORDERED", purchaseOrder: po({ status: "CLOSED" }), invoiceStatuses: ["PENDING"] }, "WAIT_FOR_APPROVAL"],
    ["received and invoice approved", { ...base, requisitionStatus: "ORDERED", purchaseOrder: po({ status: "CLOSED" }), invoiceStatuses: ["APPROVED"] }, "DONE"],
    ["one invoice approved, one exception", { ...base, requisitionStatus: "ORDERED", purchaseOrder: po({ status: "CLOSED" }), invoiceStatuses: ["APPROVED", "EXCEPTION"] }, "RESOLVE_INVOICE_EXCEPTION"],
    ["only a voided invoice left", { ...base, requisitionStatus: "ORDERED", purchaseOrder: po({ status: "CLOSED" }), invoiceStatuses: ["VOIDED"] }, "WAIT_FOR_INVOICE"],
    ["a rejected invoice does not hide an exception", { ...base, requisitionStatus: "ORDERED", purchaseOrder: po(), invoiceStatuses: ["REJECTED", "EXCEPTION"] }, "RESOLVE_INVOICE_EXCEPTION"],
    ["ordered but PO missing", { ...base, requisitionStatus: "ORDERED" }, "PLACE_ORDER"],
  ])("%s -> %s", (_name, facts, expected) => {
    expect(nextAction(facts)).toBe(expected);
  });

  it("a request with a rejected invoice and an approved one is DONE", () => {
    const facts: StatusFacts = { ...base, requisitionStatus: "ORDERED", purchaseOrder: po({ status: "CLOSED" }), invoiceStatuses: ["REJECTED", "APPROVED"] };
    expect(nextAction(facts)).toBe("DONE");
  });
});

describe("currentApproval", () => {
  const t = (iso: string) => new Date(iso);
  const submittedAt = t("2026-12-01T09:00:00Z");

  it("is the first undecided step, waiting since submission for step 0", () => {
    const steps = [
      { sequence: 0, approverRole: "MANAGER", decision: null, decidedAt: null },
      { sequence: 1, approverRole: "FINANCE", decision: null, decidedAt: null },
    ];
    expect(currentApproval(steps, submittedAt)).toEqual({ approverRole: "MANAGER", sequence: 0, since: submittedAt });
  });

  it("waits since the previous step was decided, whatever order the rows come in", () => {
    const decided = t("2026-12-02T10:00:00Z");
    const steps = [
      { sequence: 1, approverRole: "FINANCE", decision: null, decidedAt: null },
      { sequence: 0, approverRole: "MANAGER", decision: "APPROVE", decidedAt: decided },
    ];
    expect(currentApproval(steps, submittedAt)).toEqual({ approverRole: "FINANCE", sequence: 1, since: decided });
  });

  it("is null when every step is decided or there are none", () => {
    expect(currentApproval([{ sequence: 0, approverRole: "MANAGER", decision: "APPROVE", decidedAt: submittedAt }], submittedAt)).toBeNull();
    expect(currentApproval([], submittedAt)).toBeNull();
  });
});

describe("statusAccess", () => {
  it("a session sees everything", () => {
    expect(statusAccess(null)).toEqual({ purchaseOrders: true, invoices: true, budgetAmounts: true });
  });
  it("legacy:full sees everything", () => {
    expect(statusAccess(["legacy:full"])).toEqual({ purchaseOrders: true, invoices: true, budgetAmounts: true });
  });
  it("a scoped token sees only what its read scopes cover and never budget figures", () => {
    expect(statusAccess(["requisitions:read"])).toEqual({ purchaseOrders: false, invoices: false, budgetAmounts: false });
    expect(statusAccess(["requisitions:read", "purchase-orders:read"])).toEqual({ purchaseOrders: true, invoices: false, budgetAmounts: false });
    expect(statusAccess(["invoices:read"])).toEqual({ purchaseOrders: false, invoices: true, budgetAmounts: false });
  });
});
