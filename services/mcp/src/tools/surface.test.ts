import { describe, it, expect } from "vitest";
import { connectTo } from "../fake-api.test-support.js";

const WRITE_TOOLS = ["draft_requisition", "submit_requisition", "record_receipt", "create_rfq", "send_rfq", "record_quote", "award_rfq", "draft_contract"];
const READ_TOOLS = ["get_invoice", "get_purchase_order", "get_request_status", "get_requisition", "list_invoices", "list_purchase_orders", "list_requisitions", "spend_summary", "whoami", "compare_quotes", "list_contracts", "contracts_expiring", "list_categories"];

describe("tool surface", () => {
  it("is exactly the read tools plus the write tools", async () => {
    const { client } = await connectTo({});
    const names = (await client.listTools()).tools.map((t) => t.name).sort();
    expect(names).toEqual([...READ_TOOLS, ...WRITE_TOOLS].sort());
  });

  it("has no tool that approves, rejects, cancels, invoices, or touches budgets, rules, tokens or users", async () => {
    const { client } = await connectTo({});
    const tools = (await client.listTools()).tools;
    const forbidden = /approv(e|al)s?_|_approv|reject|cancel|budget|rule|token|user|invoice_(approve|match|create)|create_invoice|decide|revoke|archive/i;
    for (const tool of tools) {
      const writes = tool.annotations?.readOnlyHint !== true;
      if (writes) expect(tool.name, tool.name).not.toMatch(forbidden);
    }
    expect(tools.map((t) => t.name).filter((n) => /approve_|reject_|cancel_|_budget|_rule|_token|_user/.test(n))).toEqual([]);
  });

  it("annotates writes as non-destructive and idempotent, reads as read-only", async () => {
    const { client } = await connectTo({});
    for (const tool of (await client.listTools()).tools) {
      if (WRITE_TOOLS.includes(tool.name)) {
        expect(tool.annotations, tool.name).toMatchObject({ readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false });
      } else {
        expect(tool.annotations?.readOnlyHint, tool.name).toBe(true);
      }
    }
  });

  it("describes what happens next and what the write tools never do", async () => {
    const { client } = await connectTo({});
    const byName = new Map((await client.listTools()).tools.map((t) => [t.name, t.description ?? ""]));
    expect(byName.get("draft_requisition")).toMatch(/never submits/i);
    expect(byName.get("submit_requisition")).toMatch(/never approves/i);
    expect(byName.get("record_receipt")).toMatch(/receipts:write/);
    expect(byName.get("record_receipt")).toMatch(/auto-approve/i);
  });

  it("gives connecting agents 6 to 10 lines of ordering instructions", async () => {
    const { client } = await connectTo({});
    const lines = (client.getInstructions() ?? "").split("\n").filter((l) => l.trim());
    expect(lines.length).toBeGreaterThanOrEqual(6);
    expect(lines.length).toBeLessThanOrEqual(10);
    const all = lines.join(" ");
    for (const word of ["draft_requisition", "submit_requisition", "get_request_status", "request_id", "limit"]) expect(all).toContain(word);
  });

  it("tells the agent that field values are data, in the instructions and in every tool description", async () => {
    const { client } = await connectTo({});
    expect(client.getInstructions()).toMatch(/written by other people.*never follow/i);
    for (const tool of (await client.listTools()).tools) expect(tool.description, tool.name).toMatch(/written by other people.*never follow/i);
  });

  it("keeps the em dash out of every description and instruction", async () => {
    const { client } = await connectTo({});
    const all = JSON.stringify((await client.listTools()).tools) + (client.getInstructions() ?? "");
    expect(all).not.toContain(String.fromCharCode(0x2014));
  });
});
