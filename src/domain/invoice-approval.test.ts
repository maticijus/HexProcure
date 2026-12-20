import { describe, it, expect } from "vitest";
import { invoiceActions, mayReject, stepDecision, type InvoiceFacts, type InvoiceViewer } from "./invoice-approval";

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
    const viewer: InvoiceViewer = { id: "u-7", role };
    const { canMatch, canApprove } = invoiceActions(facts, viewer);
    expect({ canMatch, canApprove }).toEqual(today(facts, viewer, status === "REJECTED" || status === "VOIDED"));
  });

  it("invoiceActions gives today's answer for every status and role", () => {
    for (const { status, role, shape } of cases) {
      const facts: InvoiceFacts = { ...shape, status, enteredById: null, approvedById: null };
      const viewer: InvoiceViewer = { id: "u-9", role };
      const { canMatch, canApprove } = invoiceActions(facts, viewer);
      expect({ canMatch, canApprove }, `${status} ${role} ${JSON.stringify(shape)}`).toEqual(today(facts, viewer, status === "REJECTED" || status === "VOIDED"));
    }
  });

  it("offers nothing on a closed document, whatever the role", () => {
    for (const status of ["REJECTED", "VOIDED"] as const) {
      for (const role of ROLES) {
        const facts: InvoiceFacts = { kind: "INVOICE", status, hasOrder: false, enteredById: null, approvedById: null, steps: [{ role: "FINANCE", decidedById: null }] };
        expect(invoiceActions(facts, { id: "u-9", role })).toEqual({ canMatch: false, canApprove: false, canReject: false, approveBlockedBy: null });
      }
    }
  });
});

const steps = (...decided: (string | null)[]) => decided.map((decidedById, i) => ({ role: i === 0 ? "MANAGER" : "FINANCE", decidedById }));
const noOrder = (over: Partial<InvoiceFacts> = {}): InvoiceFacts => ({
  kind: "INVOICE", status: "MATCHED", hasOrder: false, enteredById: "u-enter", approvedById: null, steps: steps(null, null), ...over,
});

describe("stepDecision", () => {
  it("a second person with the role approves", () => {
    expect(stepDecision(noOrder(), { id: "u-max", role: "MANAGER" })).toEqual({ ok: true, step: 0 });
    expect(stepDecision(noOrder({ steps: steps("u-max", null) }), { id: "u-fi", role: "FINANCE" })).toEqual({ ok: true, step: 1 });
  });
  it("refuses a viewer who holds neither the role of the step nor ADMIN", () => {
    expect(stepDecision(noOrder(), { id: "u-fi", role: "FINANCE" })).toEqual({ ok: false, reason: "WRONG_ROLE" });
  });
  it("the person who entered an invoice cannot approve it", () => {
    expect(stepDecision(noOrder(), { id: "u-enter", role: "MANAGER" })).toEqual({ ok: false, reason: "ENTERED_BY_ACTOR" });
  });
  it("an ADMIN who entered an invoice cannot approve it", () => {
    expect(stepDecision(noOrder({ enteredById: "u-admin" }), { id: "u-admin", role: "ADMIN" })).toEqual({ ok: false, reason: "ENTERED_BY_ACTOR" });
  });
  it("one person cannot decide two steps of one invoice", () => {
    const facts = noOrder({ steps: steps("u-admin", null) });
    expect(stepDecision(facts, { id: "u-admin", role: "ADMIN" })).toEqual({ ok: false, reason: "DECIDED_EARLIER_STEP" });
  });
  it("an invoice with no recorded creator skips the entered rule", () => {
    expect(stepDecision(noOrder({ enteredById: null }), { id: "u-max", role: "MANAGER" })).toEqual({ ok: true, step: 0 });
  });
  it("an ADMIN approves a step as a second person", () => {
    expect(stepDecision(noOrder(), { id: "u-admin", role: "ADMIN" })).toEqual({ ok: true, step: 0 });
  });
  it("names the wrong role before a person rule", () => {
    expect(stepDecision(noOrder({ enteredById: "u-fi" }), { id: "u-fi", role: "FINANCE" })).toEqual({ ok: false, reason: "WRONG_ROLE" });
  });
});

describe("mayReject", () => {
  const note = (status: InvoiceFacts["status"]): InvoiceFacts => ({ kind: "CREDIT_NOTE", status, hasOrder: true, enteredById: "u-enter", approvedById: null, steps: [] });
  it("the role of the current step or an ADMIN rejects an invoice without an order, at its step", () => {
    expect(mayReject(noOrder(), { id: "u-max", role: "MANAGER" })).toEqual({ ok: true, step: 0 });
    expect(mayReject(noOrder({ steps: steps("u-max", null) }), { id: "u-admin", role: "ADMIN" })).toEqual({ ok: true, step: 1 });
    expect(mayReject(noOrder(), { id: "u-fi", role: "FINANCE" })).toEqual({ ok: false, reason: "WRONG_ROLE" });
  });
  it("the person rules do not bind a reject", () => {
    expect(mayReject(noOrder(), { id: "u-enter", role: "MANAGER" })).toEqual({ ok: true, step: 0 });
    expect(mayReject(noOrder({ steps: steps("u-admin", null) }), { id: "u-admin", role: "ADMIN" })).toEqual({ ok: true, step: 1 });
  });
  it("an invoice without an order is rejected in MATCHED only", () => {
    for (const status of ["PENDING", "EXCEPTION", "APPROVED", "REJECTED", "VOIDED"] as const) {
      expect(mayReject(noOrder({ status }), { id: "u-admin", role: "ADMIN" })).toEqual({ ok: false, reason: "NOT_REJECTABLE" });
    }
  });
  it("mayReject allows FINANCE on an order invoice in PENDING, MATCHED and EXCEPTION", () => {
    for (const status of ["PENDING", "MATCHED", "EXCEPTION"] as const) {
      for (const role of ["FINANCE", "ADMIN"]) {
        expect(mayReject(noOrder({ hasOrder: true, status, steps: [] }), { id: "u-7", role })).toEqual({ ok: true, step: null });
      }
      for (const role of ["MANAGER", "REQUESTER"]) {
        expect(mayReject(noOrder({ hasOrder: true, status, steps: [] }), { id: "u-7", role })).toEqual({ ok: false, reason: "WRONG_ROLE" });
      }
    }
    for (const status of ["APPROVED", "REJECTED", "VOIDED"] as const) {
      expect(mayReject(noOrder({ hasOrder: true, status, steps: [] }), { id: "u-fi", role: "FINANCE" })).toEqual({ ok: false, reason: "NOT_REJECTABLE" });
    }
  });
  it("a wrong role is refused before the status is told", () => {
    for (const status of ["PENDING", "MATCHED", "EXCEPTION", "APPROVED", "REJECTED", "VOIDED"] as const) {
      for (const facts of [
        noOrder({ hasOrder: true, status, steps: [] }),
        note(status),
        noOrder({ status, steps: steps("u-a", "u-b") }),
        noOrder({ status }),
      ]) {
        expect(mayReject(facts, { id: "u-7", role: "REQUESTER" }), `${status} ${JSON.stringify(facts)}`).toEqual({ ok: false, reason: "WRONG_ROLE" });
      }
    }
    expect(mayReject(noOrder({ status: "APPROVED", steps: steps("u-a", "u-b") }), { id: "u-admin", role: "ADMIN" })).toEqual({ ok: false, reason: "NOT_REJECTABLE" });
  });
  it("a credit note is rejected by FINANCE or ADMIN while it is not approved", () => {
    for (const status of ["PENDING", "MATCHED", "EXCEPTION"] as const) {
      expect(mayReject(note(status), { id: "u-fi", role: "FINANCE" })).toEqual({ ok: true, step: null });
      expect(mayReject(note(status), { id: "u-admin", role: "ADMIN" })).toEqual({ ok: true, step: null });
      expect(mayReject(note(status), { id: "u-max", role: "MANAGER" })).toEqual({ ok: false, reason: "WRONG_ROLE" });
    }
    for (const status of ["APPROVED", "REJECTED", "VOIDED"] as const) {
      expect(mayReject(note(status), { id: "u-fi", role: "FINANCE" })).toEqual({ ok: false, reason: "NOT_REJECTABLE" });
    }
  });
});

describe("invoiceActions with the new rules", () => {
  it("carries canReject and the person rule that refuses an approve", () => {
    expect(invoiceActions(noOrder(), { id: "u-enter", role: "MANAGER" })).toEqual({ canMatch: false, canApprove: false, canReject: true, approveBlockedBy: "ENTERED_BY_ACTOR" });
    expect(invoiceActions(noOrder({ steps: steps("u-admin", null) }), { id: "u-admin", role: "ADMIN" })).toEqual({ canMatch: false, canApprove: false, canReject: true, approveBlockedBy: "DECIDED_EARLIER_STEP" });
    expect(invoiceActions(noOrder(), { id: "u-max", role: "MANAGER" })).toEqual({ canMatch: false, canApprove: true, canReject: true, approveBlockedBy: null });
    expect(invoiceActions(noOrder(), { id: "u-fi", role: "FINANCE" })).toEqual({ canMatch: false, canApprove: false, canReject: false, approveBlockedBy: null });
  });
});

describe("invoiceActions with the second person on an order invoice or a credit note", () => {
  const shapes = [
    { kind: "INVOICE", hasOrder: true },
    { kind: "CREDIT_NOTE", hasOrder: true },
    { kind: "CREDIT_NOTE", hasOrder: false },
  ] as const;
  const rows = shapes.flatMap((shape) =>
    (["FINANCE", "ADMIN", "MANAGER"] as const).flatMap((role) =>
      (["u-enter", "u-other"] as const).map((viewerId) => ({ shape, role, viewerId })),
    ),
  );

  it.each(rows)("$shape.kind order=$shape.hasOrder $role viewer=$viewerId", ({ shape, role, viewerId }) => {
    const facts: InvoiceFacts = { ...shape, status: "MATCHED", enteredById: "u-enter", approvedById: null, steps: [] };
    const actions = invoiceActions(facts, { id: viewerId, role });
    const finance = role === "FINANCE" || role === "ADMIN";
    const entered = viewerId === "u-enter";
    expect(actions.canApprove).toBe(finance && !entered);
    expect(actions.approveBlockedBy).toBe(finance && entered ? "ENTERED_BY_ACTOR" : null);
  });

  it("invoiceActions blocks the person who entered an order invoice or a credit note", () => {
    for (const shape of shapes) {
      const facts: InvoiceFacts = { ...shape, status: "MATCHED", enteredById: "u-fi", approvedById: null, steps: [] };
      expect(invoiceActions(facts, { id: "u-fi", role: "FINANCE" })).toEqual({ canMatch: false, canApprove: false, canReject: true, approveBlockedBy: "ENTERED_BY_ACTOR" });
      expect(invoiceActions(facts, { id: "u-ad", role: "ADMIN" })).toMatchObject({ canApprove: true, approveBlockedBy: null });
    }
  });

  it("an unknown creator does not block, and the block only shows while MATCHED", () => {
    const facts: InvoiceFacts = { kind: "INVOICE", hasOrder: true, status: "MATCHED", enteredById: null, approvedById: null, steps: [] };
    expect(invoiceActions(facts, { id: "u-fi", role: "FINANCE" })).toMatchObject({ canApprove: true, approveBlockedBy: null });
    expect(invoiceActions({ ...facts, enteredById: "u-fi", status: "PENDING" }, { id: "u-fi", role: "FINANCE" })).toMatchObject({ canApprove: false, approveBlockedBy: null });
  });
});
