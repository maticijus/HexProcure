import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { ApiError, type ApiClient } from "../api.js";
import { findLastPrice, type PastOrder } from "../lookup.js";
import { resolveLineCategories } from "./categories.js";
import { loadOptions, type MissingField, notCreated, resolveField } from "./resolve.js";
import { currencyCode, idempotencyKey, MAX_PG_INT, ok, registerWrite, requestId } from "./shared.js";

const MAX_HISTORY = 10;

const line = z.object({
  description: z.string().trim().min(1).max(500),
  quantity: z.number().int().min(1).max(1_000_000),
  unit_price_minor: z.number().int().min(0).max(MAX_PG_INT).optional().describe("Price of ONE unit in minor units (cents). Leave out when unknown: the tool will ask, and may suggest the last price paid."),
  kind: z.enum(["GOODS", "SERVICE"]).optional(),
  category: z.string().trim().min(1).max(200).optional().describe("Spend category: exact name or id (see list_categories)"),
});
type Line = z.infer<typeof line>;

const lines = z
  .array(line)
  .min(1)
  .max(50)
  .refine((all) => all.every((l) => l.quantity * (l.unit_price_minor ?? 0) <= MAX_PG_INT) && all.reduce((s, l) => s + l.quantity * (l.unit_price_minor ?? 0), 0) <= MAX_PG_INT, "A line or the total exceeds 2147483647 minor units");

async function purchaseHistory(client: ApiClient, supplierId: string): Promise<PastOrder[]> {
  const list = (await client.get("/purchase-orders", { supplierId, limit: MAX_HISTORY })) as { purchaseOrders: { id: string }[] };
  const details = await Promise.all(list.purchaseOrders.map((po) => client.get(`/purchase-orders/${po.id}`)));
  return details as PastOrder[];
}

async function suggestions(client: ApiClient, supplierId: string, currency: string, wanted: Line[], notes: string[]) {
  const found = new Map<number, unknown>();
  let history: PastOrder[];
  try {
    history = await purchaseHistory(client, supplierId);
  } catch (error) {
    const why = error instanceof ApiError && error.status === 403 ? `the token lacks ${/scope (\S+)/.exec(error.message)?.[1] ?? "purchase-orders:read"}` : "the lookup failed";
    notes.push(`No price suggestions: ${why}.`);
    return found;
  }
  wanted.forEach((l, i) => {
    if (l.unit_price_minor !== undefined) return;
    const last = findLastPrice(l.description, currency, history);
    if (last) found.set(i, { ...last, isSuggestion: true, note: "Last price paid to this supplier for the same description. A suggestion only: confirm it with the human, then pass it as unit_price_minor." });
  });
  return found;
}

async function findMissing(client: ApiClient, a: { supplier?: string; cost_center?: string; currency: string; lines: Line[] }) {
  const options = await loadOptions(client);
  const supplier = resolveField("supplier", "supplier", a.supplier, options.suppliers);
  const costCenter = resolveField("cost_center", "cost center", a.cost_center, options.costCenters);
  const categories = await resolveLineCategories(client, a.lines);
  const missing = [supplier.missing, costCenter.missing, ...categories.missing].filter((m): m is MissingField => m !== undefined);
  const notes: string[] = [];
  const hints = supplier.item && a.lines.some((l) => l.unit_price_minor === undefined) ? await suggestions(client, supplier.item.id, a.currency, a.lines, notes) : new Map<number, unknown>();
  a.lines.forEach((l, i) => {
    if (l.unit_price_minor !== undefined) return;
    missing.push({ field: `lines[${i}].unit_price_minor`, reason: `No unit price given for "${l.description}".`, suggestion: hints.get(i) });
  });
  return { missing, notes, supplier: supplier.item, costCenter: costCenter.item, categoryIds: categories.ids };
}

export function registerDraftTool(server: McpServer, client: ApiClient) {
  registerWrite(
    server,
    "draft_requisition",
    "Create a DRAFT purchase requisition for one supplier and one cost center from a list of items. " +
      "Supplier and cost center are matched by exact id, then by exact name ignoring case; nothing is guessed. A price you leave out is never invented: at most the last price paid is offered as a labelled suggestion. " +
      "If anything required is missing or ambiguous, NOTHING is created and the result lists missing_fields with candidates: ask your human, then call again. " +
      "When everything resolves a DRAFT is created. This tool never submits it, never approves anything and never orders; call submit_requisition after the human agrees. Needs requisitions:write and requisitions:read; price suggestions also use purchase-orders:read.",
    {
      supplier: z.string().trim().min(1).max(200).optional().describe("Supplier id or exact name"),
      cost_center: z.string().trim().min(1).max(200).optional().describe("Cost center id or exact name"),
      currency: currencyCode.optional().describe("Default EUR"),
      lines,
      request_id: requestId,
    },
    async (a) => {
      const currency = a.currency ?? "EUR";
      const { missing, notes, supplier, costCenter, categoryIds } = await findMissing(client, { ...a, currency });
      if (missing.length > 0 || !supplier || !costCenter) return ok(notCreated(missing, notes, "draft_requisition"));
      const key = idempotencyKey(a.request_id);
      const res = await client.post(
        "/requisitions",
        {
          clientReference: key,
          supplierId: supplier.id,
          costCenterId: costCenter.id,
          currency,
          lines: a.lines.map((l, i) => ({ description: l.description, quantity: l.quantity, unitPriceMinor: l.unit_price_minor, kind: l.kind ?? "GOODS", ...(categoryIds.has(i) ? { categoryId: categoryIds.get(i) } : {}) })),
        },
        { idempotencyKey: key },
      );
      const created = res.body as { id: string; status: string };
      return ok({
        created: true,
        replayed: res.replayed,
        requisition: {
          id: created.id,
          status: created.status,
          supplier,
          costCenter,
          currency,
          totalMinor: a.lines.reduce((sum, l) => sum + l.quantity * (l.unit_price_minor ?? 0), 0),
          lines: a.lines.map((l) => ({ description: l.description, quantity: l.quantity, unitPriceMinor: l.unit_price_minor, kind: l.kind ?? "GOODS" })),
        },
        notes,
        next: "This is a draft only. Show it to the human; if they agree, call submit_requisition with this id.",
      });
    },
  );
}
