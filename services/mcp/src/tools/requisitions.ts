import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { ApiError, type ApiClient, describeError } from "../api.js";
import { fail, idempotencyKey, json, ok, registerRead, registerWrite, requestId, uuid } from "./shared.js";

const REJECTION_STATUSES = new Set([400, 422]);

export const NEXT_ACTION_HINT: Record<string, string> = {
  SUBMIT: "A draft nobody has submitted. Confirm the details with the human, then call submit_requisition.",
  WAIT_FOR_APPROVAL: "Waiting on a human: the approver named in pendingApproval, or finance approving an invoice. Nothing for you to do except tell the human who is blocking.",
  PLACE_ORDER: "Approved, but no purchase order exists yet. A human with ordering rights has to order it.",
  RECEIVE_GOODS: "Ordered. Waiting for the goods or service acceptance to be recorded (record_receipt needs the receipts:write scope).",
  WAIT_FOR_INVOICE: "Everything is received. Waiting for the supplier's invoice.",
  RESOLVE_INVOICE_EXCEPTION: "An invoice failed matching. A human has to resolve it.",
  DONE: "Ordered, received and the invoice approved. Nothing left to do.",
  REJECTED: "A human rejected this requisition. The requester can edit it in the app in a signed-in session, which returns it to DRAFT; after that it can be submitted again. This server cannot edit it: tell the human what was rejected and let them decide.",
  CANCELLED: "A person cancelled this requisition. It is final. Nothing for you to do except tell the human.",
};

interface SubmitResponse {
  status?: string;
  autoApproved?: boolean;
  purchaseOrderId?: string;
  totalMinor?: number;
  steps?: number;
  autoApproval?: { reason?: unknown };
}

async function nextApprover(client: ApiClient, requisitionId: string) {
  try {
    const status = (await client.get(`/requisitions/${requisitionId}/status`)) as { pendingApproval?: unknown };
    return status.pendingApproval ?? null;
  } catch {
    return null;
  }
}

async function describeSubmitted(client: ApiClient, requisitionId: string, body: SubmitResponse, replayed: boolean) {
  const base = { requisition_id: requisitionId, replayed, total_minor: body.totalMinor };
  if (body.status === "ORDERED" && body.autoApproved) {
    return {
      ...base,
      outcome: "AUTO_APPROVED_AND_ORDERED",
      purchase_order_id: body.purchaseOrderId,
      message: `Approved automatically within this token's limits, with no human step. Purchase order ${body.purchaseOrderId} now exists. Next: goods receipt, then the supplier invoice.`,
    };
  }
  if (body.status === "SUBMITTED") {
    const approver = (await nextApprover(client, requisitionId)) as { approverRole?: string } | null;
    const reason = body.autoApproval?.reason;
    return {
      ...base,
      outcome: "WAITING_FOR_HUMAN_APPROVAL",
      ...(typeof reason === "string" && /^[A-Z_]{1,40}$/.test(reason) && { auto_approval_reason: reason }),
      approval_steps: body.steps,
      next_approver: approver,
      message: `Not approved yet and no purchase order exists. It was routed to human approval (${body.steps ?? "?"} step(s))${approver?.approverRole ? `; next approver role: ${approver.approverRole}` : ""}. This server cannot approve it. Tell the human, and check get_request_status later.`,
    };
  }
  return { ...base, outcome: "UNKNOWN", message: "The API accepted the submit but returned an unexpected status; check get_request_status.", response: body };
}

interface StatusBody {
  status?: string;
  purchaseOrder?: { id?: string } | string | null;
  pendingApproval?: { approverRole?: string } | null;
}

const uncertain = (id: string, why: string) => ({
  isError: true,
  content: [{ type: "text" as const, text: json({ outcome: "UNCERTAIN_CHECK_STATUS", requisition_id: id, message: why }) }],
});

/** A 409 is not a rejection: the first attempt may have gone through. Ask the app what is true. */
async function resolveConflict(client: ApiClient, id: string, error: ApiError) {
  if (error.code === "IDEMPOTENCY_IN_PROGRESS") {
    return ok({ outcome: "IN_PROGRESS_CHECK_LATER", requisition_id: id, message: "The first attempt with this request_id may still be running. Check get_request_status in a moment; do not submit again under a new request_id." });
  }
  let status: StatusBody;
  try {
    status = (await client.get(`/requisitions/${id}/status`)) as StatusBody;
  } catch {
    return uncertain(id, "The submit hit a conflict and the status could not be read, so it is unknown whether it went through. Call get_request_status before doing anything else; do not order again.");
  }
  const state = status.status;
  if (state === "ORDERED" || state === "SUBMITTED" || state === "APPROVED") {
    const po = typeof status.purchaseOrder === "object" && status.purchaseOrder ? (status.purchaseOrder.id ?? null) : null;
    return ok({
      outcome: "ALREADY_SUBMITTED",
      requisition_id: id,
      requisition_status: state,
      purchase_order_id: po,
      next_approver: status.pendingApproval ?? null,
      message: `This requisition was already submitted earlier (status ${state}${po ? `, purchase order ${po}` : ""}). Do not submit or order again; use get_request_status to follow it.`,
    });
  }
  if (error.code === "IDEMPOTENCY_UNCERTAIN" && state === "CANCELLED") {
    return uncertain(id, "An earlier attempt with this request_id never reported back. The requisition is now CANCELLED. It is final: nothing can change it. Hand it to the human.");
  }
  if (error.code === "IDEMPOTENCY_UNCERTAIN" && state === "REJECTED") {
    return uncertain(id, "An earlier attempt with this request_id never reported back. The requisition is now REJECTED. Do not submit it again with this request_id. The requester can edit it in the app in a signed-in session, which reopens it as a draft, and then it can be submitted with a new request_id. Hand it to the human.");
  }
  if (error.code === "IDEMPOTENCY_UNCERTAIN" && state === "DRAFT") {
    return uncertain(id, "An earlier attempt with this request_id never reported back. The requisition is still a DRAFT. Check get_request_status once more; submitting is guarded by the requisition's state, so one further submit cannot double-order.");
  }
  if (error.code === "IDEMPOTENCY_UNCERTAIN") {
    return uncertain(id, `An earlier attempt with this request_id never reported back, and the status read is unknown. Call get_request_status before doing anything else; do not submit again.`);
  }
  const rejected = { outcome: "REJECTED", requisition_id: id, reason: { code: error.code, message: error.message }, message: describeError(error, { write: true }) };
  return { isError: true, content: [{ type: "text" as const, text: json(rejected) }] };
}

export function registerRequisitionTools(server: McpServer, client: ApiClient) {
  registerWrite(
    server,
    "submit_requisition",
    "Submit a DRAFT requisition. Exactly one of three things happens and the result says which: " +
      "(1) AUTO_APPROVED_AND_ORDERED: the total is inside this token's auto-approve limits and the budget allows it, so it is approved and a purchase order is created at once; " +
      "(2) WAITING_FOR_HUMAN_APPROVAL: it is routed to the human approvers, nothing is ordered yet; " +
      "(3) REJECTED: the app refused it (for example a budget or validation problem), with the reason. " +
      "A requisition that already had an approval round (withdrawn, or rejected and edited) is never approved automatically; it always goes to a human. A new round needs a new request_id, because the old one replays the first answer. " +
      "When it goes to human approval although this token has auto-approve limits, auto_approval_reason says why (for example OVER_DAILY_LIMIT). " +
      "The limits and rules are enforced by the app, not here. Only submit after the human agreed to the draft. This tool never approves, rejects or cancels anything and cannot override a limit.",
    { requisition_id: uuid, request_id: requestId },
    async (a) => {
      try {
        const res = await client.post(`/requisitions/${a.requisition_id}/submit`, undefined, { idempotencyKey: idempotencyKey(a.request_id) });
        return ok(await describeSubmitted(client, a.requisition_id, res.body as SubmitResponse, res.replayed));
      } catch (error) {
        if (error instanceof ApiError && REJECTION_STATUSES.has(error.status)) {
          const rejected = { outcome: "REJECTED", requisition_id: a.requisition_id, reason: { code: error.code, message: error.message, details: error.details }, message: describeError(error, { write: true }) };
          return { isError: true, content: [{ type: "text" as const, text: json(rejected) }] };
        }
        if (error instanceof ApiError && error.status === 409) return resolveConflict(client, a.requisition_id, error);
        return fail(describeError(error, { write: true }));
      }
    },
  );

  registerRead(
    server,
    "get_request_status",
    "One answer to \"what is blocking this request\" for a requisition id: its status, the approver role that must act and since when, the budget state, the linked purchase order, receipts and invoices with their match status, and a next_action (SUBMIT, WAIT_FOR_APPROVAL, PLACE_ORDER, RECEIVE_GOODS, WAIT_FOR_INVOICE, RESOLVE_INVOICE_EXCEPTION, DONE, REJECTED, CANCELLED). Read-only. Sections your token may not read (purchase order, receipts, invoices) come back as \"not_permitted\"; the budget is only a budgetBlocked true/false, never figures. next_action is still correct, and it may therefore reveal that a purchase order or invoice exists, without ids or amounts.",
    { requisition_id: uuid },
    async (a) => {
      const status = (await client.get(`/requisitions/${a.requisition_id}/status`)) as { nextAction?: string };
      const known = status.nextAction !== undefined && Object.hasOwn(NEXT_ACTION_HINT, status.nextAction);
      return ok({ ...status, next_action: known ? status.nextAction : "UNKNOWN", next_action_hint: known ? NEXT_ACTION_HINT[status.nextAction!] : undefined });
    },
  );
}

