import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { ApiClient } from "../api.js";
import { idempotencyKey, MAX_PG_INT, ok, registerWrite, requestId, uuid } from "./shared.js";

const receiptLine = z.object({
  po_line_id: uuid,
  quantity_received: z.number().int().min(0).max(MAX_PG_INT).describe("Units received in this delivery (cumulative total may not exceed the ordered quantity). Use 0 for a service line."),
  accepted: z.boolean().optional().describe("true to accept a SERVICE line as delivered"),
});

export function registerReceiptTools(server: McpServer, client: ApiClient) {
  registerWrite(
    server,
    "record_receipt",
    "Record that goods arrived (or a service was accepted) against a purchase order. Each line names a PO line and how many units came in; a fully received order closes by itself. " +
      "Needs the receipts:write scope. By design a token with auto-approve limits can never hold that scope, so an agent that places orders cannot also confirm their delivery: expect a 403 from such a token and ask a human to record the receipt. " +
      "It never creates, approves, cancels or invoices anything. Only record what the human told you actually arrived.",
    {
      purchase_order_id: uuid,
      lines: z.array(receiptLine).min(1).max(100),
      request_id: requestId,
    },
    async (a) => {
      const res = await client.post(
        `/purchase-orders/${a.purchase_order_id}/receipts`,
        { lines: a.lines.map((l) => ({ poLineId: l.po_line_id, quantityReceived: l.quantity_received, ...(l.accepted === undefined ? {} : { accepted: l.accepted }) })) },
        { idempotencyKey: idempotencyKey(a.request_id) },
      );
      return ok({
        recorded: true,
        replayed: res.replayed,
        receipt: res.body,
        next: "Call get_request_status to see what is waiting now (usually the supplier invoice).",
      });
    },
  );
}
