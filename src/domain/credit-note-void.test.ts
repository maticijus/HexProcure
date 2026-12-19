import { describe, expect, it } from "vitest";
import { mayVoid, voidCapacityProblems, voidRefusal, type VoidFacts } from "./credit-note-void";

const note: VoidFacts = { kind: "CREDIT_NOTE", status: "APPROVED", approvedById: "u-approver" };
const viewer = (role: string, id = "u-other") => ({ id, role });

describe("mayVoid", () => {
  it.each([
    ["FINANCE", true],
    ["ADMIN", true],
    ["MANAGER", false],
    ["REQUESTER", false],
  ])("role %s: %s", (role, expected) => {
    expect(mayVoid(note, viewer(role))).toBe(expected);
  });

  it("the approver cannot void, whatever the role", () => {
    expect(voidRefusal(note, viewer("ADMIN", "u-approver"))).toBe("APPROVER");
    expect(mayVoid(note, viewer("FINANCE", "u-approver"))).toBe(false);
  });

  it("a note with no recorded approver skips the person rule", () => {
    expect(mayVoid({ ...note, approvedById: null }, viewer("FINANCE"))).toBe(true);
  });

  it.each(["PENDING", "MATCHED", "EXCEPTION", "REJECTED", "VOIDED"] as const)("status %s is refused", (status) => {
    expect(voidRefusal({ ...note, status }, viewer("FINANCE"))).toBe("NOT_APPROVED");
  });

  it("an invoice is not a credit note", () => {
    expect(voidRefusal({ ...note, kind: "INVOICE" }, viewer("FINANCE"))).toBe("NOT_A_CREDIT_NOTE");
  });

  it("a wrong role is named before a wrong status", () => {
    expect(voidRefusal({ ...note, status: "PENDING" }, viewer("REQUESTER"))).toBe("WRONG_ROLE");
  });
});

describe("voidCapacityProblems", () => {
  const goods = { poLineId: "g", kind: "GOODS" as const, ordered: 10, limit: 10 };
  const service = { poLineId: "s", kind: "SERVICE" as const, ordered: 20_000, limit: 20_000 };

  it("names nothing while every line stays inside its caps", () => {
    expect(voidCapacityProblems([{ ...goods, invoiced: 10 }, { ...service, invoiced: 20_000 }])).toEqual([]);
  });

  it("names a goods line above the ordered quantity", () => {
    expect(voidCapacityProblems([{ ...goods, invoiced: 14 }])).toEqual([{ poLineId: "g", invoiced: 14, allowed: 10 }]);
  });

  it("names a goods line above the received quantity", () => {
    expect(voidCapacityProblems([{ ...goods, limit: 6, invoiced: 7 }])).toEqual([{ poLineId: "g", invoiced: 7, allowed: 6 }]);
  });

  it("names a service line above the accepted amount", () => {
    expect(voidCapacityProblems([{ ...service, limit: 0, invoiced: 1 }])).toEqual([{ poLineId: "s", invoiced: 1, allowed: 0 }]);
  });

  it("keeps only the lines over a cap", () => {
    const rows = voidCapacityProblems([{ ...goods, invoiced: 11 }, { ...service, invoiced: 5 }]);
    expect(rows.map((r) => r.poLineId)).toEqual(["g"]);
  });
});
