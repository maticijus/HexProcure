import { describe, it, expect } from "vitest";
import { mayCancel, mayEdit, mayWithdraw, type LifecycleActor } from "./requisition-lifecycle";

const STATUSES = ["DRAFT", "SUBMITTED", "APPROVED", "REJECTED", "ORDERED", "CANCELLED"] as const;
const ROLES = ["REQUESTER", "MANAGER", "FINANCE", "ADMIN"] as const;

const actor = (role: LifecycleActor["role"], isRequester: boolean): LifecycleActor => ({ role, isRequester });

describe("requisition lifecycle rules", () => {
  it.each(STATUSES.flatMap((s) => ROLES.flatMap((r) => [true, false].map((q) => [s, r, q] as const))))(
    "%s, %s, requester=%s",
    (status, role, isRequester) => {
      const a = actor(role, isRequester);
      expect(mayEdit(status, a)).toBe(isRequester && (status === "DRAFT" || status === "REJECTED"));
      expect(mayWithdraw(status, a)).toBe(isRequester && status === "SUBMITTED");
      const draftCancel = status === "DRAFT" && (isRequester || role === "ADMIN");
      const adminCancel = ["SUBMITTED", "APPROVED", "REJECTED"].includes(status) && role === "ADMIN";
      expect(mayCancel(status, a, false)).toBe(draftCancel || adminCancel);
      expect(mayCancel(status, a, true)).toBe(draftCancel);
    },
  );

  it("an ADMIN who is not the requester can neither edit nor withdraw", () => {
    expect(mayEdit("DRAFT", actor("ADMIN", false))).toBe(false);
    expect(mayWithdraw("SUBMITTED", actor("ADMIN", false))).toBe(false);
  });
});
