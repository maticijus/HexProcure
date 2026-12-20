import { describe, it, expect } from "vitest";
import { mayResubmit } from "./invoice-resubmit";
import type { InvoiceFacts, InvoiceStatusValue } from "./invoice-approval";

const facts = (over: Partial<InvoiceFacts> = {}): InvoiceFacts => ({
  kind: "INVOICE",
  status: "REJECTED",
  hasOrder: false,
  enteredById: "fiona",
  approvedById: null,
  steps: [],
  ...over,
});
const viewer = (id: string) => ({ id, role: "FINANCE" });

describe("mayResubmit", () => {
  it("mayResubmit is true only for the person who entered a rejected invoice", () => {
    const statuses: InvoiceStatusValue[] = ["PENDING", "MATCHED", "EXCEPTION", "APPROVED", "REJECTED", "VOIDED"];
    const rows = [
      ...statuses.flatMap((status) => [
        { name: `${status} entered by viewer`, f: facts({ status }), who: "fiona", want: status === "REJECTED" },
        { name: `${status} entered by another`, f: facts({ status }), who: "ada", want: false },
      ]),
      { name: "REJECTED with an order, entered by viewer", f: facts({ hasOrder: true }), who: "fiona", want: true },
      { name: "REJECTED unknown creator", f: facts({ enteredById: null }), who: "fiona", want: false },
      { name: "REJECTED credit note by its creator", f: facts({ kind: "CREDIT_NOTE" }), who: "fiona", want: false },
      { name: "VOIDED credit note by its creator", f: facts({ kind: "CREDIT_NOTE", status: "VOIDED" }), who: "fiona", want: false },
    ];
    for (const r of rows) expect(mayResubmit(r.f, viewer(r.who)), r.name).toBe(r.want);
  });

  it("an ADMIN who did not enter it cannot resubmit", () => {
    expect(mayResubmit(facts(), { id: "root", role: "ADMIN" })).toBe(false);
  });
});
