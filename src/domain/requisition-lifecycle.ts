export type LifecycleStatus = "DRAFT" | "SUBMITTED" | "APPROVED" | "REJECTED" | "ORDERED" | "CANCELLED";

export interface LifecycleActor {
  role: "REQUESTER" | "MANAGER" | "FINANCE" | "ADMIN";
  isRequester: boolean;
}

/** Only the requester rewrites a request, and only before it is waiting on or past a decision. */
export function mayEdit(status: LifecycleStatus, actor: LifecycleActor): boolean {
  return actor.isRequester && (status === "DRAFT" || status === "REJECTED");
}

/** Only the requester pulls a request back from approval. */
export function mayWithdraw(status: LifecycleStatus, actor: LifecycleActor): boolean {
  return actor.isRequester && status === "SUBMITTED";
}

/** A draft is cancelled by its requester or an ADMIN. A request in the approval flow is cancelled by an ADMIN,
 *  and only while no live purchase order exists. ORDERED and CANCELLED answer false for everyone. */
export function mayCancel(status: LifecycleStatus, actor: LifecycleActor, hasLiveOrder: boolean): boolean {
  if (status === "DRAFT") return actor.isRequester || actor.role === "ADMIN";
  if (status === "SUBMITTED" || status === "APPROVED" || status === "REJECTED") return actor.role === "ADMIN" && !hasLiveOrder;
  return false;
}
