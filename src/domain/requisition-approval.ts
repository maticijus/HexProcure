export interface RequisitionApprovalFacts {
  requesterId: string;
  approverRole: string;
}

export interface RequisitionViewer {
  id: string;
  role: string;
}

export type RequisitionRefusal = "WRONG_ROLE" | "REQUESTED_BY_ACTOR";
export type RequisitionDecision = { ok: true } | { ok: false; reason: RequisitionRefusal };

/** Whether the viewer may decide the step. The role of the row or ADMIN may decide; the requester may not approve
 *  (an ADMIN is bound like everyone else). A reject is not bound by the person rule. */
export function requisitionDecision(
  facts: RequisitionApprovalFacts,
  viewer: RequisitionViewer,
  decision: "approve" | "reject",
): RequisitionDecision {
  if (viewer.role !== facts.approverRole && viewer.role !== "ADMIN") return { ok: false, reason: "WRONG_ROLE" };
  if (decision === "approve" && viewer.id === facts.requesterId) return { ok: false, reason: "REQUESTED_BY_ACTOR" };
  return { ok: true };
}
