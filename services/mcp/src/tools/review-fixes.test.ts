import { describe, it, expect } from "vitest";
import { ApiError } from "../api.js";
import { connectTo, created, parsed, text } from "../fake-api.test-support.js";

const SUP_A = "11111111-1111-4111-8111-111111111111";
const SUP_B = "22222222-2222-4222-8222-222222222222";
const RFQ = "44444444-4444-4444-8444-444444444444";
const LINE1 = "66666666-6666-4666-8666-666666666666";
const LINE2 = "77777777-7777-4777-8777-777777777777";
const QUOTE = "55555555-5555-4555-8555-555555555555";
type Conn = Awaited<ReturnType<typeof connectTo>>["client"];
const call = (client: Conn, name: string, args: Record<string, unknown>) => client.callTool({ name, arguments: args });

// the API lists lines from position 0, in no promised order
const rfq = {
  id: RFQ, number: "RFQ-1", status: "SENT", currency: "EUR",
  lines: [{ id: LINE2, rfqId: RFQ, position: 1, description: "Stand", quantity: 3, unit: null }, { id: LINE1, rfqId: RFQ, position: 0, description: "Monitor", quantity: 3, unit: null }],
  suppliers: [{ supplierId: SUP_A, name: "Acme GmbH" }],
  quotes: [{ id: QUOTE, supplierId: SUP_A, status: "RECEIVED", prices: { [LINE1]: 100 } }],
  comparison: [{ quoteId: QUOTE, complete: false, prices: { [LINE1]: 100 } }],
};

describe("one line numbering in every tool", () => {
  it("compare_quotes numbers lines from 1, never shows position, and the numbers round-trip into record_quote", async () => {
    const { client, calls } = await connectTo({ [`GET /rfqs/${RFQ}`]: rfq, [`POST /rfqs/${RFQ}/quotes`]: created({ quoteId: QUOTE, complete: true, totalMinor: 1 }) });
    const out = parsed(await call(client, "compare_quotes", { rfq_id: RFQ }));
    expect(JSON.stringify(out)).not.toMatch(/position/);
    expect(out.lines).toEqual([
      { line: 1, rfq_line_id: LINE1, description: "Monitor", quantity: 3, unit: null },
      { line: 2, rfq_line_id: LINE2, description: "Stand", quantity: 3, unit: null },
    ]);
    const prices = out.lines.map((l: { line: number }) => ({ line: l.line, unit_price_minor: l.line * 10 }));
    await call(client, "record_quote", { rfq_id: RFQ, supplier: "Acme GmbH", prices, request_id: "q1" });
    expect((calls.find((c) => c.method === "POST")!.body as { prices: unknown }).prices).toEqual([
      { rfqLineId: LINE1, unitPriceMinor: 10 },
      { rfqLineId: LINE2, unitPriceMinor: 20 },
    ]);
  });

  it("record_quote also takes rfq_line_id, and not both or neither", async () => {
    const { client, calls } = await connectTo({ [`GET /rfqs/${RFQ}`]: rfq, [`POST /rfqs/${RFQ}/quotes`]: created({ quoteId: QUOTE, complete: true, totalMinor: 1 }) });
    await call(client, "record_quote", { rfq_id: RFQ, supplier: "Acme GmbH", prices: [{ rfq_line_id: LINE2, unit_price_minor: 5 }], request_id: "q2" });
    expect((calls.find((c) => c.method === "POST")!.body as { prices: unknown }).prices).toEqual([{ rfqLineId: LINE2, unitPriceMinor: 5 }]);
    const before = calls.length;
    for (const prices of [
      [{ line: 1, rfq_line_id: LINE1, unit_price_minor: 1 }],
      [{ unit_price_minor: 1 }],
      [{ line: 1, unit_price_minor: 1 }, { rfq_line_id: LINE1, unit_price_minor: 2 }],
    ]) {
      const res = await call(client, "record_quote", { rfq_id: RFQ, supplier: "Acme GmbH", prices, request_id: "q3" }).catch(() => ({ isError: true }));
      expect(res.isError === true || parsed(res).recorded === false).toBe(true);
    }
    expect(calls.slice(before).filter((c) => c.method === "POST")).toHaveLength(0);
  });

  it("create_rfq output never shows position either", async () => {
    const { client } = await connectTo({
      "GET /meta/options": { suppliers: [{ id: SUP_A, name: "Acme GmbH" }], costCenters: [] },
      "POST /rfqs": created({ id: RFQ, number: "RFQ-1", status: "DRAFT", lines: [{ id: LINE1, position: 0, description: "Monitor", quantity: 1 }] }),
    });
    const out = parsed(await call(client, "create_rfq", { title: "T", lines: [{ description: "Monitor", quantity: 1 }], suppliers: [SUP_A], request_id: "r1" }));
    expect(JSON.stringify(out)).not.toMatch(/position/);
  });
});

describe("request_id is required on every write tool", () => {
  it("is in the required list of each tool that is not read-only", async () => {
    const { client } = await connectTo({});
    const writes = (await client.listTools()).tools.filter((t) => t.annotations?.readOnlyHint === false);
    expect(writes.map((t) => t.name).sort()).toEqual(["award_rfq", "create_rfq", "draft_contract", "draft_requisition", "record_quote", "record_receipt", "send_rfq", "submit_requisition"]);
    for (const tool of writes) {
      expect(tool.inputSchema.required, tool.name).toContain("request_id");
      expect(JSON.stringify(tool.inputSchema.properties?.request_id), tool.name).toMatch(/retry/i);
    }
  });
});

describe("categories show where they sit", () => {
  const tree = { categories: [{ id: SUP_A, name: "Software", parentId: null }, { id: SUP_B, name: "Cloud", parentId: SUP_A }, { id: LINE1, name: "Cloud", parentId: LINE2 }, { id: LINE2, name: "Hardware", parentId: null }] };

  it("list_categories adds a path", async () => {
    const { client } = await connectTo({ "GET /categories": tree });
    const out = parsed(await call(client, "list_categories", {}));
    expect(out.categories.map((c: { id: string; path: string }) => [c.id, c.path])).toEqual([[SUP_A, "Software"], [SUP_B, "Software > Cloud"], [LINE1, "Hardware > Cloud"], [LINE2, "Hardware"]]);
  });

  it("candidates carry the path so same-named children can be told apart", async () => {
    const { client } = await connectTo({
      "GET /meta/options": { suppliers: [{ id: SUP_A, name: "Acme" }], costCenters: [{ id: SUP_B, name: "IT" }] },
      "GET /categories": tree,
    });
    const out = parsed(await call(client, "draft_requisition", { supplier: SUP_A, cost_center: SUP_B, lines: [{ description: "x", quantity: 1, unit_price_minor: 1, category: "cloud" }], request_id: "d1" }));
    expect(out.missing_fields[0].candidates).toEqual([{ id: SUP_B, name: "Cloud", path: "Software > Cloud" }, { id: LINE1, name: "Cloud", path: "Hardware > Cloud" }]);
  });
});

describe("refusals the agent must hand to a person", () => {
  it("send_rfq reports the daily send limit as a person's decision, not 'retry later'", async () => {
    const { client } = await connectTo({ [`POST /rfqs/${RFQ}/send`]: new ApiError(429, "RATE_LIMITED", "This token has already sent 10 RFQs in the last 24 hours") });
    const res = await call(client, "send_rfq", { rfq_id: RFQ, request_id: "s1" });
    expect(res.isError).toBe(true);
    expect(text(res)).toMatch(/ask your human/i);
    expect(text(res)).not.toMatch(/retry later/i);
  });

  it("send_rfq says it needs sourcing:send", async () => {
    const { client } = await connectTo({});
    const tool = (await client.listTools()).tools.find((t) => t.name === "send_rfq")!;
    expect(tool.description).toMatch(/sourcing:send/);
  });
});

describe("draft_contract owner", () => {
  it("has no owner_user_id input and sends no owner", async () => {
    const { client, calls } = await connectTo({
      "GET /meta/options": { suppliers: [{ id: SUP_A, name: "Acme" }], costCenters: [] },
      "POST /contracts": created({ id: "c1", status: "DRAFT" }),
    });
    const tool = (await client.listTools()).tools.find((t) => t.name === "draft_contract")!;
    expect(Object.keys(tool.inputSchema.properties ?? {})).not.toContain("owner_user_id");
    await call(client, "draft_contract", { supplier: SUP_A, title: "T", type: "MSA", start_date: "2027-01-01", request_id: "c1" });
    expect(calls.some((c) => c.path === "/auth/tokens/me")).toBe(false);
    expect(JSON.stringify(calls.find((c) => c.method === "POST")!.body)).not.toMatch(/owner/i);
  });
});
