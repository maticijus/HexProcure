import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { ApiClient } from "../api.js";
import { resolveCategory } from "./categories.js";
import { loadOptions, type MissingField, notCreated, resolveField } from "./resolve.js";
import { currencyCode, idempotencyKey, MAX_PG_INT, ok, registerRead, registerWrite, requestId, uuid } from "./shared.js";

export const CONTRACT_STATUS = ["DRAFT", "ACTIVE", "EXPIRING", "EXPIRED", "TERMINATED"] as const;
const CONTRACT_TYPE = ["MSA", "SUPPLY", "SERVICE", "LICENCE", "LEASE", "NDA", "OTHER"] as const;
const text = (max: number) => z.string().trim().min(1).max(max);

export function registerContractTools(server: McpServer, client: ApiClient) {
  registerRead(
    server,
    "list_contracts",
    "List supplier contracts, newest first, with their computed status, notice deadline and days left. Fields such as the value or notes may be absent depending on the token owner's role. Needs contracts:read.",
    { status: z.enum(CONTRACT_STATUS).optional(), supplier_id: uuid.optional(), limit: z.number().int().min(1).max(100).optional() },
    async (a) => ok(await client.get("/contracts", { status: a.status, supplierId: a.supplier_id, limit: a.limit })),
  );

  registerRead(
    server,
    "contracts_expiring",
    "Contracts whose notice deadline (or end date when there is no notice period) is within the next N days, soonest first, including ones already past their deadline but not yet ended. Default 60 days. Needs contracts:read.",
    { days: z.number().int().min(1).max(3650).optional() },
    async (a) => ok(await client.get("/contracts/expiring", { days: a.days })),
  );

  registerWrite(
    server,
    "draft_contract",
    "Create a DRAFT supplier contract record (supplier matched by exact id or exact name; nothing is guessed). It is owned by the token's owner (the app sets that; an agent cannot choose or change an owner). It creates a draft only: activating, renewing or terminating a contract is for humans and this server has no tool for it. The app lets only ADMIN or FINANCE owners write contracts. Needs contracts:write and requisitions:read.",
    {
      supplier: text(200),
      title: text(200),
      type: z.enum(CONTRACT_TYPE),
      start_date: z.iso.date(),
      end_date: z.iso.date().optional(),
      notice_period_days: z.number().int().min(0).max(3650).optional(),
      auto_renew: z.boolean().optional(),
      renewal_term_months: z.number().int().min(1).max(120).optional(),
      total_value_minor: z.number().int().min(0).max(MAX_PG_INT).optional().describe("Total value in minor units (cents)"),
      currency: currencyCode.optional(),
      cost_center: text(200).optional().describe("Cost center id or exact name"),
      category: text(200).optional().describe("Spend category: exact name or id (see list_categories)"),
      notes: text(2000).optional(),
      request_id: requestId,
    },
    async (a) => {
      const options = await loadOptions(client);
      const supplier = resolveField("supplier", "supplier", a.supplier, options.suppliers);
      const cc = a.cost_center === undefined ? undefined : resolveField("cost_center", "cost center", a.cost_center, options.costCenters);
      const cat = await resolveCategory(client, "category", a.category);
      const missing = [supplier.missing, cc?.missing, cat.missing].filter((m): m is MissingField => m !== undefined);
      if (missing.length > 0 || !supplier.item) return ok(notCreated(missing, [], "draft_contract"));
      const res = await client.post(
        "/contracts",
        {
          supplierId: supplier.item.id,
          title: a.title,
          type: a.type,
          startDate: a.start_date,
          endDate: a.end_date,
          noticePeriodDays: a.notice_period_days,
          autoRenew: a.auto_renew,
          renewalTermMonths: a.renewal_term_months,
          totalValueMinor: a.total_value_minor,
          currency: a.currency,
          costCenterId: cc?.item?.id,
          categoryId: cat.id,
          notes: a.notes,
        },
        { idempotencyKey: idempotencyKey(a.request_id) },
      );
      return ok({ created: true, replayed: res.replayed, contract: res.body, next: "This is a DRAFT record. A human has to review and activate it in HexProcure; there is no agent tool for that." });
    },
  );
}
