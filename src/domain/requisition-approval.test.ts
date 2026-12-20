import { describe, it, expect } from "vitest";
import { requisitionDecision } from "./requisition-approval";

const OK = { ok: true };
const WRONG = { ok: false, reason: "WRONG_ROLE" };
const SELF = { ok: false, reason: "REQUESTED_BY_ACTOR" };

// viewer role, viewer is the requester, decision, answer; the step role is MANAGER
const TABLE = [
  ["REQUESTER", false, "approve", WRONG],
  ["REQUESTER", false, "reject", WRONG],
  ["REQUESTER", true, "approve", WRONG],
  ["REQUESTER", true, "reject", WRONG],
  ["MANAGER", false, "approve", OK],
  ["MANAGER", false, "reject", OK],
  ["MANAGER", true, "approve", SELF],
  ["MANAGER", true, "reject", OK],
  ["FINANCE", false, "approve", WRONG],
  ["FINANCE", false, "reject", WRONG],
  ["FINANCE", true, "approve", WRONG],
  ["FINANCE", true, "reject", WRONG],
  ["ADMIN", false, "approve", OK],
  ["ADMIN", false, "reject", OK],
  ["ADMIN", true, "approve", SELF],
  ["ADMIN", true, "reject", OK],
] as const;

describe("requisitionDecision", () => {
  it("requisitionDecision gives the answer for every role and person", () => {
    for (const [role, isRequester, decision, expected] of TABLE) {
      const facts = { requesterId: "u-req", approverRole: "MANAGER" };
      const viewer = { id: isRequester ? "u-req" : "u-other", role };
      expect(requisitionDecision(facts, viewer, decision), `${role} requester=${isRequester} ${decision}`).toEqual(expected);
    }
  });

  it("a wrong role is refused as a wrong role before the person rule is read", () => {
    expect(requisitionDecision({ requesterId: "a", approverRole: "FINANCE" }, { id: "a", role: "MANAGER" }, "approve")).toEqual({ ok: false, reason: "WRONG_ROLE" });
  });
});
