import { eq } from "drizzle-orm";
import { rfqs, users } from "@/lib/db/schema";
import { canTransition, type RfqStatus } from "@/domain/sourcing";
import { DomainError, type Tx } from "@/lib/services/p2p/shared";

export type Rfq = typeof rfqs.$inferSelect;

const BUYER_ROLES = new Set(["MANAGER", "FINANCE", "ADMIN"]);

export async function loadActor(tx: Tx, actorUserId: string) {
  const [actor] = await tx.select().from(users).where(eq(users.id, actorUserId));
  if (!actor) throw new DomainError("NOT_FOUND", "Actor not found");
  return actor;
}

export const isBuyer = (role: string) => BUYER_ROLES.has(role);

export async function assertBuyer(tx: Tx, actorUserId: string) {
  const actor = await loadActor(tx, actorUserId);
  if (!isBuyer(actor.role)) throw new DomainError("FORBIDDEN", "Requires MANAGER, FINANCE or ADMIN role");
  return actor;
}

/** The row lock serializes every state change on one RFQ; the loser re-reads the new status. */
export async function lockRfq(tx: Tx, rfqId: string): Promise<Rfq> {
  const [rfq] = await tx.select().from(rfqs).where(eq(rfqs.id, rfqId)).for("update");
  if (!rfq) throw new DomainError("NOT_FOUND", "RFQ not found");
  return rfq;
}

export async function moveRfq(tx: Tx, rfq: Rfq, to: RfqStatus, label: string) {
  if (!canTransition(rfq.status, to)) {
    throw new DomainError("INVALID_STATE", `Cannot ${label} an RFQ in status ${rfq.status}`);
  }
  await tx.update(rfqs).set({ status: to, updatedAt: new Date() }).where(eq(rfqs.id, rfq.id));
}
