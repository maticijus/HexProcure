import { type McpServer, ResourceTemplate } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { type ApiClient, describeError } from "../api.js";
import { json, ok, registerRead, uuid } from "./shared.js";

const limit = z.number().int().min(1).max(100).optional().describe("Max rows, 1 to 100 (default 50)");

export const REQUISITION_STATUS = ["DRAFT", "SUBMITTED", "APPROVED", "REJECTED", "ORDERED", "CANCELLED"] as const;
export const PO_STATUS = ["OPEN", "CLOSED", "CANCELLED"] as const;
export const INVOICE_STATUS = ["PENDING", "MATCHED", "EXCEPTION", "APPROVED", "REJECTED", "VOIDED"] as const;

export function registerReadTools(server: McpServer, client: ApiClient) {
  const read = <S extends z.ZodRawShape>(
    name: string,
    description: string,
    schema: S,
    request: (args: z.infer<z.ZodObject<S>>) => Promise<unknown>,
  ) => registerRead(server, name, description, schema, async (args) => ok(await request(args)));

  read(
    "list_requisitions",
    "List purchase requisitions, newest first. status is one of DRAFT, SUBMITTED, APPROVED, REJECTED, ORDERED, CANCELLED (CANCELLED is final). Amounts are minor units plus a formatted string in the row currency.",
    {
      status: z.enum(REQUISITION_STATUS).optional(),
      cost_center_id: uuid.optional(),
      request_id: z.string().min(1).max(100).regex(/^[A-Za-z0-9._:-]+$/).optional().describe("Find the draft you created with this request_id, for example after a timeout"),
      limit,
    },
    (a) => client.get("/requisitions", { status: a.status, costCenterId: a.cost_center_id, reference: a.request_id, limit: a.limit }),
  );
  read(
    "get_requisition",
    "Get one requisition with its lines, its approvals and the linked purchase order id. approvals lists every approval round: a decision replaced by a later round carries supersededAt, an empty supersededAt marks the current round.",
    { id: uuid },
    (a) => client.get(`/requisitions/${a.id}`),
  );
  read(
    "list_purchase_orders",
    "List purchase orders, newest first.",
    { status: z.enum(PO_STATUS).optional(), supplier_id: uuid.optional(), limit },
    (a) => client.get("/purchase-orders", { status: a.status, supplierId: a.supplier_id, limit: a.limit }),
  );
  read(
    "get_purchase_order",
    "Get one purchase order with lines: ordered, received, accepted and invoiced quantities.",
    { id: uuid },
    (a) => client.get(`/purchase-orders/${a.id}`),
  );
  read(
    "list_invoices",
    "List invoices and credit notes from suppliers in one list, newest first; kind says which (INVOICE or CREDIT_NOTE, a credit note names the invoice it credits). status is one of PENDING, MATCHED, EXCEPTION, APPROVED, REJECTED, VOIDED; REJECTED and VOIDED are closed statuses: a REJECTED invoice (not a credit note) can be edited and resubmitted in the app by the person who entered it, which sends it through matching and approval again (without an order that is a new approval round); VOIDED and a REJECTED credit note stay final. Each row has totals, tax and payment fields.",
    { status: z.enum(INVOICE_STATUS).optional(), limit },
    (a) => client.get("/invoices", { status: a.status, limit: a.limit }),
  );
  read(
    "get_invoice",
    "Get one invoice or credit note with its lines, three-way match exceptions and approvalSteps. enteredBy is the person who entered it and approvedBy the person who approved it; a REJECTED or VOIDED document carries closedAt, closedBy and closeReason. openMinor, openNetMinor and openGrossMinor are 0 once the invoice is PAID.",
    { id: uuid },
    (a) => client.get(`/invoices/${a.id}`),
  );
  read(
    "spend_summary",
    "Approved-invoice spend grouped by supplier, cost center or month, per currency. Needs a FINANCE or ADMIN token.",
    {
      group_by: z.enum(["supplier", "costCenter", "month"]).optional().describe("Default supplier"),
      from: z.iso.date().optional().describe("YYYY-MM-DD"),
      to: z.iso.date().optional().describe("YYYY-MM-DD"),
    },
    (a) => client.get("/analytics/spend", { groupBy: a.group_by, from: a.from, to: a.to }),
  );
  read(
    "whoami",
    "Show this server's own API token: kind, label, scopes, the owner's role, expiry, and for an agent token the auto-approve limits with what is already used in the last 24 hours and what remains today. Call it first to learn what you may do and how much you may buy without a human.",
    {},
    () => client.get("/auth/tokens/me"),
  );
}

export function registerResources(server: McpServer, client: ApiClient) {
  const resource = (name: string, scheme: string, path: string) =>
    server.registerResource(
      name,
      new ResourceTemplate(`hexprocure://${scheme}/{id}`, { list: undefined }),
      { description: `${name} as JSON, same payload as the get tool`, mimeType: "application/json" },
      async (uri, variables) => {
        const parsed = uuid.safeParse(variables.id);
        if (!parsed.success) throw new Error("Resource id must be a UUID");
        try {
          const body = await client.get(`${path}/${parsed.data}`);
          return { contents: [{ uri: uri.href, mimeType: "application/json", text: json(body) }] };
        } catch (error) {
          throw new Error(describeError(error));
        }
      },
    );
  resource("purchase-order", "po", "/purchase-orders");
  resource("invoice", "invoice", "/invoices");
}
