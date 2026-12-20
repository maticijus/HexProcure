import { and, eq, isNull, ne, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { approvals, purchaseOrders, requisitionLines, requisitions, users } from "@/lib/db/schema";
import { mayCancel, mayEdit, mayWithdraw, type LifecycleActor } from "@/domain/requisition-lifecycle";
import type { RequisitionInput } from "@/domain/requisition-input";
import { assertSession, audit, DomainError, type Tx } from "./shared";

const SESSION_ONLY = "Withdraw, edit and cancel of a requisition need a signed-in session, not an API token";

async function lockRequisition(tx: Tx, id: string, actorId: string) {
  const [req] = await tx.select().from(requisitions).where(eq(requisitions.id, id)).for("update");
  if (!req) throw new DomainError("NOT_FOUND", "Requisition not found");
  const [user] = await tx.select({ role: users.role }).from(users).where(eq(users.id, actorId));
  if (!user) throw new DomainError("NOT_FOUND", "Actor not found");
  const actor: LifecycleActor = { role: user.role, isRequester: req.requesterId === actorId };
  return { req, actor };
}

/** Rows stay in the table and in the audit trail; a superseded row counts for nothing. */
async function supersedeLiveApprovals(tx: Tx, requisitionId: string) {
  await tx
    .update(approvals)
    .set({ supersededAt: sql`now()` })
    .where(and(eq(approvals.requisitionId, requisitionId), isNull(approvals.supersededAt)));
}

export async function withdrawRequisition(id: string, actorId: string) {
  assertSession(SESSION_ONLY);
  return db.transaction(async (tx) => {
    const { req, actor } = await lockRequisition(tx, id, actorId);
    if (req.status !== "SUBMITTED") throw new DomainError("INVALID_STATE", `Cannot withdraw from ${req.status}`);
    if (!mayWithdraw(req.status, actor)) throw new DomainError("FORBIDDEN", "Only the requester can withdraw a requisition");
    await supersedeLiveApprovals(tx, id);
    await tx.update(requisitions).set({ status: "DRAFT" }).where(eq(requisitions.id, id));
    await audit(tx, "requisition", id, "WITHDRAWN", actorId, { from: req.status, to: "DRAFT" });
    return { status: "DRAFT" as const };
  });
}

export async function editRequisition(id: string, input: RequisitionInput, actorId: string) {
  assertSession(SESSION_ONLY);
  return db.transaction(async (tx) => {
    const { req, actor } = await lockRequisition(tx, id, actorId);
    if (req.status !== "DRAFT" && req.status !== "REJECTED") throw new DomainError("INVALID_STATE", `Cannot edit from ${req.status}`);
    if (!mayEdit(req.status, actor)) throw new DomainError("FORBIDDEN", "Only the requester can edit a requisition");
    if (req.status === "REJECTED") await supersedeLiveApprovals(tx, id);
    await tx
      .update(requisitions)
      .set({
        status: "DRAFT",
        supplierId: input.supplierId,
        costCenterId: input.costCenterId,
        currency: input.currency,
        ...(input.clientReference === undefined ? {} : { clientReference: input.clientReference }),
      })
      .where(eq(requisitions.id, id));
    // No table references requisition_lines.id, so the lines are replaced, not patched.
    await tx.delete(requisitionLines).where(eq(requisitionLines.requisitionId, id));
    await tx.insert(requisitionLines).values(input.lines.map((l) => ({ requisitionId: id, ...l })));
    await audit(tx, "requisition", id, "EDITED", actorId, { from: req.status, to: "DRAFT", lineCount: input.lines.length });
    return { status: "DRAFT" as const };
  });
}

export async function cancelRequisition(id: string, actorId: string) {
  assertSession(SESSION_ONLY);
  return db.transaction(async (tx) => {
    const { req, actor } = await lockRequisition(tx, id, actorId);
    const [order] = await tx
      .select({ id: purchaseOrders.id })
      .from(purchaseOrders)
      .where(and(eq(purchaseOrders.requisitionId, id), ne(purchaseOrders.status, "CANCELLED")))
      .limit(1);
    if (order) throw new DomainError("INVALID_STATE", "Cancel the purchase order first");
    if (!mayCancel(req.status, { role: "ADMIN", isRequester: true }, false)) {
      throw new DomainError("INVALID_STATE", `Cannot cancel from ${req.status}`);
    }
    if (!mayCancel(req.status, actor, false)) {
      throw new DomainError("FORBIDDEN", req.status === "DRAFT" ? "Only the requester or an ADMIN can cancel a draft" : "Only an ADMIN can cancel this requisition");
    }
    const changed = await tx
      .update(requisitions)
      .set({ status: "CANCELLED" })
      .where(and(eq(requisitions.id, id), eq(requisitions.status, req.status)))
      .returning({ id: requisitions.id });
    if (changed.length === 0) throw new DomainError("INVALID_STATE", "The requisition changed, try again");
    await supersedeLiveApprovals(tx, id);
    await audit(tx, "requisition", id, "CANCELLED", actorId, { from: req.status, to: "CANCELLED" });
    return { status: "CANCELLED" as const };
  });
}
