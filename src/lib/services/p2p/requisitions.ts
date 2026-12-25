import { and, eq, isNull, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import {
  apiTokens,
  approvals,
  integrationEvents,
  requisitionLines,
  requisitions,
  suppliers,
  users,
} from "@/lib/db/schema";
import { decideAgentAutoApproval, type NotAutoApprovedReason } from "@/domain/agent-approval";
import { requisitionDecision } from "@/domain/requisition-approval";
import { toTokenContext, type TokenContext } from "@/lib/services/api-tokens";
import { loadApprovalChain } from "./approval-chain";
import { countEligibleApprovers } from "./eligible-approvers";
import { actorMayOrder, budgetAllows, createPurchaseOrderInTx } from "./purchase-orders";
import { assertSession, audit, DomainError, type DbOrTx, type Tx } from "./shared";

type Requisition = typeof requisitions.$inferSelect;
type Approval = typeof approvals.$inferSelect;
type ApprovalStep = Awaited<ReturnType<typeof loadApprovalChain>>[number];

async function loadSubmittable(tx: Tx, requisitionId: string) {
  // The row lock makes a human and an agent submit of one requisition take turns.
  const [req] = await tx.select().from(requisitions).where(eq(requisitions.id, requisitionId)).for("update");
  if (!req) throw new DomainError("NOT_FOUND", "Requisition not found");
  if (req.status !== "DRAFT") {
    throw new DomainError("INVALID_STATE", `Cannot submit from ${req.status}`);
  }
  const lines = await tx
    .select()
    .from(requisitionLines)
    .where(eq(requisitionLines.requisitionId, requisitionId));
  if (lines.length === 0) {
    throw new DomainError("INVALID_STATE", "Requisition has no lines");
  }
  const total = lines.reduce((s, l) => s + l.quantity * l.unitPriceMinor, 0);
  return { req, total };
}

async function persistSubmission(
  tx: Tx,
  requisitionId: string,
  chain: ApprovalStep[],
  total: number,
  actorUserId: string,
  autoApproval?: object,
) {
  await tx.insert(approvals).values(
    chain.map((step, i) => ({
      requisitionId,
      ruleId: step.ruleId,
      approverRole: step.approverRole,
      sequence: i,
    })),
  );
  await tx.update(requisitions).set({ status: "SUBMITTED" }).where(eq(requisitions.id, requisitionId));
  await audit(tx, "requisition", requisitionId, "SUBMITTED", actorUserId, { total, ...(autoApproval && { autoApproval }) });
}

async function emitApprovalRequests(tx: Tx, req: Requisition, chain: ApprovalStep[], total: number) {
  const [supplierRow] = await tx.select().from(suppliers).where(eq(suppliers.id, req.supplierId));
  const roleUsers = await tx
    .select({ email: users.email, role: users.role })
    .from(users)
    .where(isNull(users.deactivatedAt));
  for (const step of chain) {
    const recipients = roleUsers.filter((u) => u.role === step.approverRole).map((u) => u.email);
    if (recipients.length === 0) continue;
    await tx.insert(integrationEvents).values({
      eventType: "APPROVAL_REQUESTED",
      payload: {
        to: recipients,
        requisitionId: req.id,
        supplier: supplierRow?.name ?? "",
        totalMinor: total,
        currency: req.currency,
      },
    });
  }
}

async function assertCanSubmit(tx: Tx, requesterId: string, actorUserId: string) {
  if (requesterId === actorUserId) return;
  const [actor] = await tx.select().from(users).where(eq(users.id, actorUserId));
  if (actor?.role !== "ADMIN") {
    throw new DomainError("FORBIDDEN", "Only the requester or an ADMIN can submit");
  }
}

/** Serializes every submit of one agent token: the 24h spend read and the decision
 *  that follows happen under this row lock, so two submits cannot both pass the
 *  daily cap. Limits and scopes are re-read under the lock, not trusted from the
 *  request. */
async function lockAgentToken(tx: Tx, tokenId: string): Promise<TokenContext> {
  const [row] = await tx.select().from(apiTokens).where(eq(apiTokens.id, tokenId)).for("update");
  if (!row || row.revokedAt) throw new DomainError("FORBIDDEN", "Invalid or revoked API token");
  return toTokenContext(row);
}

export async function autoApprovedSpendLast24h(tx: DbOrTx, tokenId: string): Promise<number> {
  const [row] = await tx
    .select({ spent: sql<string>`coalesce(sum(${requisitions.autoApprovedTotalMinor}), 0)::text` })
    .from(requisitions)
    .where(sql`${requisitions.autoApprovedTokenId} = ${tokenId} AND ${requisitions.autoApprovedAt} > now() - interval '24 hours'`);
  return Number(row.spent);
}

async function autoApproveAndOrder(
  tx: Tx,
  req: Requisition,
  chain: ApprovalStep[],
  total: number,
  actorUserId: string,
  token: TokenContext,
  spentTodayMinor: number,
) {
  const limits = token.limits!;
  await tx.insert(approvals).values(
    chain.map((step, i) => ({
      requisitionId: req.id,
      ruleId: step.ruleId,
      approverRole: step.approverRole,
      sequence: i,
      decision: "APPROVE",
      comment: `Auto-approved within limits of agent token ${token.agentLabel}`,
      decidedAt: new Date(),
    })),
  );
  await tx
    .update(requisitions)
    .set({ status: "APPROVED", autoApprovedTokenId: token.id, autoApprovedTotalMinor: total, autoApprovedAt: sql`now()` })
    .where(eq(requisitions.id, req.id));
  await audit(tx, "requisition", req.id, "SUBMITTED", actorUserId, { total });
  await audit(tx, "requisition", req.id, "REQUISITION_AUTO_APPROVED", actorUserId, {
    totalMinor: total,
    currency: req.currency,
    limitMinor: limits.limitMinor,
    dailyLimitMinor: limits.dailyLimitMinor,
    spentTodayMinor,
    token: { id: token.id, kind: token.kind, label: token.agentLabel },
  });
  const po = await createPurchaseOrderInTx(tx, req.id, actorUserId);
  return { status: "ORDERED" as const, totalMinor: total, steps: chain.length, autoApproved: true as const, purchaseOrderId: po.purchaseOrderId };
}

interface NotAutoApproved {
  approved: false;
  reason: NotAutoApprovedReason;
  limitMinor: number;
  dailyLimitMinor: number;
  spentTodayMinor: number;
  currency: string;
}

/** `order` when the requisition was auto-approved. Otherwise it follows the normal approval rules, and
 *  `refused` says why. Neither for a token without limits. */
async function tryAutoApprove(
  tx: Tx,
  req: Requisition,
  chain: ApprovalStep[],
  total: number,
  actorUserId: string,
  token: TokenContext,
): Promise<{ order?: Awaited<ReturnType<typeof autoApproveAndOrder>>; refused?: NotAutoApproved }> {
  if (!token.limits) return {};
  const { limitMinor, dailyLimitMinor, currency } = token.limits;
  const spentTodayMinor = await autoApprovedSpendLast24h(tx, token.id);
  const refused = (reason: NotAutoApprovedReason) => ({
    refused: { approved: false as const, reason, limitMinor, dailyLimitMinor, spentTodayMinor, currency },
  });
  if (!token.scopes.includes("purchase-orders:write")) return refused("NO_ORDER_SCOPE");
  // A second round (withdrawn, edited or rejected earlier) always goes to a human.
  const [earlier] = await tx.select({ id: approvals.id }).from(approvals).where(eq(approvals.requisitionId, req.id)).limit(1);
  if (earlier) return refused("EARLIER_ROUND");
  // roles change after minting: an owner who may no longer order gets the human path
  if (!(await actorMayOrder(tx, actorUserId))) return refused("OWNER_MAY_NOT_ORDER");
  const decision = decideAgentAutoApproval({
    totalMinor: total,
    currency: req.currency,
    limitMinor,
    dailyLimitMinor,
    limitCurrency: currency,
    spentTodayMinor,
  });
  // token.limits is set, so NOT_CONFIGURED cannot come back
  if (!decision.autoApprove) return refused(decision.reason as NotAutoApprovedReason);
  if (!(await budgetAllows(tx, req, total))) return refused("BUDGET");
  return { order: await autoApproveAndOrder(tx, req, chain, total, actorUserId, token, spentTodayMinor) };
}

export async function submitRequisition(requisitionId: string, actorUserId: string, requestToken: TokenContext | null = null) {
  return db.transaction(async (tx) => {
    const token = requestToken?.kind === "agent" ? await lockAgentToken(tx, requestToken.id) : null;
    const { req, total } = await loadSubmittable(tx, requisitionId);
    await assertCanSubmit(tx, req.requesterId, actorUserId);
    const chain = await loadApprovalChain(tx, req.currency, total);
    const auto: Awaited<ReturnType<typeof tryAutoApprove>> = token ? await tryAutoApprove(tx, req, chain, total, actorUserId, token) : {};
    if (auto.order) return auto.order;
    await persistSubmission(tx, requisitionId, chain, total, actorUserId, auto.refused);
    await emitApprovalRequests(tx, req, chain, total);
    return {
      status: "SUBMITTED" as const,
      totalMinor: total,
      steps: chain.length,
      ...(auto.refused && { autoApproval: { approved: false as const, reason: auto.refused.reason } }),
    };
  });
}

const REQUESTED_BY_ACTOR = "The person who requested a requisition cannot approve it";

async function loadDecidableApproval(tx: Tx, approvalId: string, actorUserId: string, decision: "approve" | "reject") {
  const [actor] = await tx.select().from(users).where(eq(users.id, actorUserId));
  if (!actor) throw new DomainError("NOT_FOUND", "Actor not found");

  const [approval] = await tx.select().from(approvals).where(eq(approvals.id, approvalId));
  if (!approval) throw new DomainError("NOT_FOUND", "Approval not found");

  const wrongRole = () => new DomainError("FORBIDDEN", `Requires ${approval.approverRole} role`);
  // The role does not depend on the requisition, so a wrong role is refused before its row lock.
  const byRole = requisitionDecision({ requesterId: "", approverRole: approval.approverRole }, { id: actor.id, role: actor.role }, decision);
  if (!byRole.ok && byRole.reason === "WRONG_ROLE") throw wrongRole();

  const [req] = await tx.select().from(requisitions).where(eq(requisitions.id, approval.requisitionId)).for("update");
  const verdict = requisitionDecision(
    { requesterId: req?.requesterId ?? "", approverRole: approval.approverRole },
    { id: actor.id, role: actor.role },
    decision,
  );
  const [fresh] = await tx.select().from(approvals).where(eq(approvals.id, approvalId));
  if (fresh.supersededAt) {
    throw new DomainError("INVALID_STATE", "This approval belongs to an earlier round");
  }
  if (fresh.decision) {
    throw new DomainError("INVALID_STATE", "Approval already decided");
  }
  if (!req || req.status !== "SUBMITTED") {
    throw new DomainError("INVALID_STATE", `Cannot decide an approval while the requisition is ${req?.status ?? "missing"}`);
  }
  if (!verdict.ok) {
    const none = (await countEligibleApprovers(tx, approval.approverRole, [req.requesterId])) === 0;
    throw new DomainError(
      "FORBIDDEN",
      REQUESTED_BY_ACTOR +
        (none ? `. No other active user holds the role ${approval.approverRole} or ADMIN: add one to approve this requisition` : ""),
    );
  }
  return fresh;
}

async function notifyRequester(tx: Tx, requisitionId: string, outcome: "APPROVED" | "REJECTED") {
  const [req] = await tx.select().from(requisitions).where(eq(requisitions.id, requisitionId));
  if (!req) return;
  const [requester] = await tx.select().from(users).where(eq(users.id, req.requesterId));
  if (!requester) return;
  await tx.insert(integrationEvents).values({
    eventType: "REQUISITION_DECIDED",
    payload: { to: [requester.email], requisitionId, decision: outcome },
  });
}

async function rejectApproval(
  tx: Tx,
  approval: Approval,
  actorUserId: string,
  comment: string | undefined,
) {
  await tx.update(approvals).set({ decision: "REJECT", decidedByUserId: actorUserId, comment, decidedAt: new Date() }).where(eq(approvals.id, approval.id));
  await tx.update(requisitions).set({ status: "REJECTED" }).where(eq(requisitions.id, approval.requisitionId));
  await audit(tx, "requisition", approval.requisitionId, "REJECTED", actorUserId);
  await notifyRequester(tx, approval.requisitionId, "REJECTED");
  return { requisitionStatus: "REJECTED" as const };
}

async function approveStep(
  tx: Tx,
  approval: Approval,
  actorUserId: string,
  comment: string | undefined,
) {
  await tx.update(approvals).set({ decision: "APPROVE", decidedByUserId: actorUserId, comment, decidedAt: new Date() }).where(eq(approvals.id, approval.id));

  const remaining = await tx
    .select()
    .from(approvals)
    .where(and(eq(approvals.requisitionId, approval.requisitionId), isNull(approvals.supersededAt), eq(approvals.decision, "APPROVE")));
  const all = await tx
    .select()
    .from(approvals)
    .where(and(eq(approvals.requisitionId, approval.requisitionId), isNull(approvals.supersededAt)));

  if (remaining.length !== all.length) return { requisitionStatus: "SUBMITTED" as const };
  await tx.update(requisitions).set({ status: "APPROVED" }).where(eq(requisitions.id, approval.requisitionId));
  await audit(tx, "requisition", approval.requisitionId, "APPROVED", actorUserId);
  await notifyRequester(tx, approval.requisitionId, "APPROVED");
  return { requisitionStatus: "APPROVED" as const };
}

export async function decideApproval(
  approvalId: string,
  actorUserId: string,
  decision: "approve" | "reject",
  comment?: string,
) {
  assertSession("Approving or rejecting a requisition needs a signed-in session, not an API token");
  return db.transaction(async (tx) => {
    const approval = await loadDecidableApproval(tx, approvalId, actorUserId, decision);
    return decision === "reject"
      ? rejectApproval(tx, approval, actorUserId, comment)
      : approveStep(tx, approval, actorUserId, comment);
  });
}
