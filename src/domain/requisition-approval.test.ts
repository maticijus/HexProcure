import { describe, it, expect } from "vitest";
import { requisitionDecision } from "./requisition-approval";

const ROLES = ["REQUESTER", "MANAGER", "FINANCE", "ADMIN"] as const;

describe("requisitionDecision", () => {
  it("requisitionDecision gives the answer for every role and person", () => {
    for (const role of ROLES) {
      for (const isRequester of [false, true]) {
        for (const decision of ["approve", "reject"] as const) {
          const facts = { requesterId: "u-req", approverRole: "MANAGER" };
          const viewer = { id: isRequester ? "u-req" : "u-other", role };
          const wrongRole = role !== "MANAGER" && role !== "ADMIN";
          const expected = wrongRole
            ? { ok: false, reason: "WRONG_ROLE" }
            : isRequester && decision === "approve"
              ? { ok: false, reason: "REQUESTED_BY_ACTOR" }
              : { ok: true };
          expect(requisitionDecision(facts, viewer, decision), `${role} requester=${isRequester} ${decision}`).toEqual(expected);
        }
      }
    }
  });

  it("a wrong role is refused as a wrong role before the person rule is read", () => {
    expect(requisitionDecision({ requesterId: "a", approverRole: "FINANCE" }, { id: "a", role: "MANAGER" }, "approve")).toEqual({ ok: false, reason: "WRONG_ROLE" });
  });
});
