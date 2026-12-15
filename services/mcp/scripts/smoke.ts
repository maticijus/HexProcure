// Drives the built MCP server over stdio against a running HexProcure app.
//   HEXPROCURE_URL=http://localhost:3917 HEXPROCURE_TOKEN=hxp_... npx tsx scripts/smoke.ts
// The token needs sourcing:read, sourcing:write and sourcing:send (sending an RFQ is its own scope).
// Needs the seeded demo data (scripts/seed.ts): supplier "Acme Office GmbH", cost center "IT", plus two more suppliers
// ("Harbor Rope Co", "Northwind Marine Supply") for the RFQ. Sending the RFQ emails them when SMTP_URL is set: leave it unset.
// Prints a trimmed transcript; the token is never printed.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { fileURLToPath } from "node:url";

const host = new URL(process.env.HEXPROCURE_URL ?? "http://invalid").hostname;
if (host !== "localhost" && host !== "127.0.0.1") {
  console.error("smoke.ts creates real requisitions and purchase orders: it only runs against localhost or 127.0.0.1");
  process.exit(1);
}
const token = process.env.HEXPROCURE_TOKEN ?? "";
const entry = fileURLToPath(new URL("../dist/index.js", import.meta.url));
const transport = new StdioClientTransport({
  command: "node",
  args: [entry],
  env: { ...process.env, HEXPROCURE_URL: process.env.HEXPROCURE_URL ?? "", HEXPROCURE_TOKEN: token } as Record<string, string>,
});
const client = new Client({ name: "smoke", version: "0" });

async function call(name: string, args: Record<string, unknown>) {
  const res = await client.callTool({ name, arguments: args });
  const text = ((res.content as { text: string }[])[0]?.text ?? "").split(token).join("<token>");
  console.log(`\n> ${name} ${JSON.stringify(args)}${res.isError ? "   [isError]" : ""}`);
  console.log(text.length > 1400 ? `${text.slice(0, 1400)}\n... (trimmed)` : text);
  const value = JSON.parse(text) as Record<string, any>;
  return "data_notice" in value ? value.data : value; // reads come wrapped as { data_notice, data }
}

await client.connect(transport);
console.log("instructions:\n" + client.getInstructions());
console.log("\ntools: " + (await client.listTools()).tools.map((t) => t.name).join(", "));

await call("whoami", {});
const desk = { description: "standing desk", quantity: 2 };
await call("draft_requisition", { supplier: "Acme Office GmbH", cost_center: "IT", lines: [desk], request_id: "smoke-missing-price" });
const drafted = await call("draft_requisition", { supplier: "Acme Office GmbH", cost_center: "IT", lines: [{ ...desk, quantity: 1, unit_price_minor: 44_900 }], request_id: "smoke-draft-1" });
const id = drafted.requisition.id as string;
await call("submit_requisition", { requisition_id: id, request_id: "smoke-submit-1" });
await call("get_request_status", { requisition_id: id });

const big = await call("draft_requisition", { supplier: "Acme Office GmbH", cost_center: "IT", lines: [{ ...desk, quantity: 4, unit_price_minor: 44_900 }], request_id: "smoke-draft-2" });
await call("submit_requisition", { requisition_id: big.requisition.id, request_id: "smoke-submit-2" });
await call("get_request_status", { requisition_id: big.requisition.id });

// An agent can never approve: no tool exists, and the app refuses the same token on the REST route.
const detail = await call("get_requisition", { id: big.requisition.id });
const approvalId = detail.approvals?.[0]?.id as string | undefined;
if (approvalId) {
  const res = await fetch(new URL(`/api/v1/approvals/${approvalId}/decide`, process.env.HEXPROCURE_URL), {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ decision: "approve" }),
  });
  console.log(`\n> (REST, not an MCP tool) POST /approvals/${approvalId}/decide approve\n${res.status} ${(await res.text()).split(token).join("<token>")}`);
}

// Sourcing: three quotes, compare, award into a DRAFT requisition.
const lines = [{ description: "27 inch monitor", quantity: 3 }, { description: "monitor stand", quantity: 3 }];
const suppliers = ["Acme Office GmbH", "Harbor Rope Co", "Northwind Marine Supply"];
const names = await call("create_rfq", { title: "Monitors", lines, suppliers, request_id: "smoke-rfq-1" });
const rfq = names.created ? names : await call("create_rfq", { title: "Monitors", lines, suppliers: suppliers.slice(0, 1), request_id: "smoke-rfq-1b" });
const rfqId = rfq.rfq.id as string;
await call("send_rfq", { rfq_id: rfqId, request_id: "smoke-send-1" });
const invited = ((await call("compare_quotes", { rfq_id: rfqId })).suppliers as { name: string }[]).map((x) => x.name);
const price = [26_900, 25_500, 27_400];
for (const [i, name] of invited.slice(0, 3).entries()) {
  await call("record_quote", { rfq_id: rfqId, supplier: name, valid_until: "2027-12-31", lead_time_days: 7, prices: [{ line: 1, unit_price_minor: price[i] }, { line: 2, unit_price_minor: 2_000 }], request_id: `smoke-quote-${i}` });
}
const cmp = await call("compare_quotes", { rfq_id: rfqId });
const best = (cmp.comparison as { quoteId: string; lowestTotal: boolean }[]).find((c) => c.lowestTotal);
if (best) await call("award_rfq", { rfq_id: rfqId, quote_id: best.quoteId, cost_center: "IT", request_id: "smoke-award-1" });
await call("list_contracts", { limit: 5 });
await call("list_categories", {});
await client.close();
