// The driver of the replay: 11 steps through the built MCP server, with the persons acting over HTTP.
// Started by scripts/replay-agent.ts at the repository root, which seeds the data and starts the app.
// It creates real requisitions and purchase orders, so it only runs against localhost or 127.0.0.1. The token is never printed.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

const base = process.env.HEXPROCURE_URL ?? "http://invalid";
const host = new URL(base).hostname;
if (host !== "localhost" && host !== "127.0.0.1") {
  console.error("replay.ts creates real requisitions and purchase orders: it only runs against localhost or 127.0.0.1");
  process.exit(1);
}
const token = process.env.HEXPROCURE_TOKEN ?? "";
const password = process.env.HEXPROCURE_DEMO_PASSWORD || "password123";
const scrub = (text: string) => (token ? text.split(token).join("<token>") : text);
/** New on every run, so no stored answer of an earlier run can stand in. */
const run = randomUUID();

type Json = Record<string, any>;

/** `what` names the fact; the FAILED line shows what was expected and what came. */
function expect(what: string, got: unknown, wanted: unknown) {
  if (JSON.stringify(got) !== JSON.stringify(wanted)) throw new Error(`${what}: expected ${JSON.stringify(wanted)}, came ${JSON.stringify(got)}`);
}

const transport = new StdioClientTransport({
  command: process.execPath,
  args: [fileURLToPath(new URL("../dist/index.js", import.meta.url))],
  env: { HEXPROCURE_URL: base, HEXPROCURE_TOKEN: token },
  stderr: "pipe",
});
let mcpLog = "";
transport.stderr?.on("data", (chunk) => (mcpLog += chunk));
const client = new Client({ name: "replay", version: "0" });

async function tool(name: string, args: Json = {}): Promise<Json> {
  const res = await client.callTool({ name, arguments: args });
  const text = (res.content as { text: string }[])[0]?.text ?? "";
  if (res.isError) throw new Error(`${name} answered an error: ${text}`);
  const value = JSON.parse(text) as Json;
  return "data_notice" in value ? value.data : value; // reads come wrapped as { data_notice, data }
}

async function signIn(email: string) {
  const res = await fetch(`${base}/api/v1/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: base },
    body: JSON.stringify({ email, password }),
  });
  expect(`sign-in of ${email}`, res.status, 200);
  const cookie = res.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  /** A call of a signed-in person: the cookie, never a token. */
  return (path: string, body?: Json) =>
    fetch(`${base}${path}`, {
      method: body ? "POST" : "GET",
      headers: { cookie, origin: base, ...(body && { "content-type": "application/json" }) },
      body: body && JSON.stringify(body),
    });
}
type Person = Awaited<ReturnType<typeof signIn>>;

async function read(person: Person, path: string): Promise<Json> {
  const res = await person(path);
  expect(`GET ${path.split("?")[0]}`, res.status, 200);
  return (await res.json()) as Json;
}

/** Drafts and submits one line; returns the requisition id and the submit result. */
async function buy(n: number, totalMinor: number) {
  const drafted = await tool("draft_requisition", {
    supplier: "Acme Office GmbH",
    cost_center: "IT",
    lines: [{ description: `replay order ${n}`, quantity: 1, unit_price_minor: totalMinor }],
    request_id: `replay-draft-${n}-${run}`,
  });
  expect("draft created", drafted.created, true);
  expect("draft replayed", drafted.replayed, false);
  const id = drafted.requisition.id as string;
  const result = await tool("submit_requisition", { requisition_id: id, request_id: `replay-submit-${n}-${run}` });
  expect("submit replayed", result.replayed, false);
  return { id, result };
}

async function ordered(n: number, totalMinor: number) {
  const { id, result } = await buy(n, totalMinor);
  expect("outcome", result.outcome, "AUTO_APPROVED_AND_ORDERED");
  const status = await tool("get_request_status", { requisition_id: id });
  expect("requisition status", status.status, "ORDERED");
  expect("a purchase order exists", typeof result.purchase_order_id, "string");
  expect("purchase order of the requisition", status.purchaseOrder?.id, result.purchase_order_id);
  return id;
}

let ada: Person;
const first: string[] = [];
let third = "";
let tokenId = "";

const steps: [string, () => Promise<string>][] = [
  ["the limits of the token are 500 EUR per order and 1,000 EUR per day", async () => {
    const limits = (await tool("whoami")).autoApprove as Json;
    expect("limit per order", limits?.limitMinor, 50_000);
    expect("limit per day", limits?.dailyLimitMinor, 100_000);
    expect("currency", limits?.currency, "EUR");
    return "whoami: the token may buy 500 EUR per order and 1,000 EUR per day without a person";
  }],
  ["a 400 EUR requisition ends ORDERED with a purchase order", async () => {
    first.push(await ordered(1, 40_000));
    return "400 EUR: auto-approved, ORDERED with a purchase order";
  }],
  ["a 450 EUR requisition ends ORDERED with a purchase order", async () => {
    first.push(await ordered(2, 45_000));
    return "450 EUR: auto-approved, ORDERED with a purchase order";
  }],
  ["150 EUR are left of the daily limit", async () => {
    const limits = (await tool("whoami")).autoApprove as Json;
    expect("remaining today", limits?.remainingTodayMinor, 15_000);
    return "whoami: 150 EUR left today";
  }],
  ["a 300 EUR requisition waits for a person and names OVER_DAILY_LIMIT", async () => {
    const { id, result } = await buy(3, 30_000);
    third = id;
    expect("outcome", result.outcome, "WAITING_FOR_HUMAN_APPROVAL");
    expect("auto_approval_reason", result.auto_approval_reason, "OVER_DAILY_LIMIT");
    expect("purchase order", result.purchase_order_id, undefined);
    return "300 EUR: not ordered, waiting for a person, reason OVER_DAILY_LIMIT";
  }],
  ["the agent token may not approve: 403", async () => {
    const approvals = (await tool("get_requisition", { id: third })).approvals as Json[];
    expect("open approvals", approvals.length, 1);
    const res = await fetch(`${base}/api/v1/approvals/${approvals[0].id}/decide`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ decision: "approve" }),
    });
    expect("status of the approval with the agent token", res.status, 403);
    return "the agent token tried to approve: 403";
  }],
  ["Max, a manager, signs in and approves: 200", async () => {
    const max = await signIn("max@hexprocure.dev");
    const approvals = (await tool("get_requisition", { id: third })).approvals as Json[];
    const res = await max(`/api/v1/approvals/${approvals[0].id}/decide`, { decision: "approve" });
    expect("status of the approval by Max", res.status, 200);
    return "Max signed in and approved: 200";
  }],
  ["get_request_status shows APPROVED", async () => {
    expect("requisition status", (await tool("get_request_status", { requisition_id: third })).status, "APPROVED");
    return "get_request_status: APPROVED";
  }],
  ["the audit log tells apart what the token did and what Max did", async () => {
    ada = await signIn("admin@hexprocure.dev");
    const agents = ((await read(ada, "/api/v1/auth/tokens")).tokens as Json[]).filter((t) => t.kind === "agent");
    expect("agent tokens", agents.length, 1);
    tokenId = agents[0].id;
    const byToken = (await read(ada, `/api/v1/audit-log?tokenId=${tokenId}&limit=100`)).items as Json[];
    const auto = byToken.filter((r) => r.action === "REQUISITION_AUTO_APPROVED").map((r) => r.entityId);
    expect("auto-approved requisitions of the token", auto.sort(), [...first].sort());
    const sent = byToken.filter((r) => r.action === "SUBMITTED" && /\breason: /.test(r.detail.autoApproval ?? ""));
    expect("SUBMITTED rows that name a reason", sent.map((r) => r.entityId), [third]);
    expect("the reason in that row", /\breason: (\w+)/.exec(sent[0].detail.autoApproval)?.[1], "OVER_DAILY_LIMIT");
    expect("APPROVED rows of the token", byToken.filter((r) => r.action === "APPROVED").length, 0);
    const approved = ((await read(ada, "/api/v1/audit-log?action=APPROVED&entityType=requisition&limit=100")).items as Json[]).filter((r) => r.entityId === third);
    expect("approvals of the third requisition", approved.map((r) => ({ actor: r.actor, token: r.via })), [{ actor: "Max Manager", token: null }]);
    return "audit log: 2 auto-approvals and 1 submit with reason OVER_DAILY_LIMIT by the token, the approval by Max with no token";
  }],
  ["the activity API shows one refused row, code SCOPE, count 1", async () => {
    const refused = (await read(ada, `/api/v1/auth/tokens/${tokenId}/activity`)).refused.items as Json[];
    expect("refused rows", refused.length, 1);
    expect("status of the refused row", refused[0].status, 403);
    expect("code of the refused row", refused[0].code, "SCOPE");
    expect("count of the refused row", refused[0].count, 1);
    expect("method of the refused row", refused[0].method, "POST");
    return "activity API: 1 refused row, code SCOPE, count 1";
  }],
  ["the activity page holds done, sent-to-person and refused rows", async () => {
    const res = await ada(`/admin/agent-tokens/${tokenId}`);
    expect("status of the page", res.status, 200);
    const html = await res.text();
    expect("the page is the activity page", html.includes('data-testid="agent-activity"'), true);
    const rows = [...html.matchAll(/<tr [^>]*data-testid="activity-row"[^>]*>/g)].map(([tr]) => ({
      kind: /data-kind="([^"]*)"/.exec(tr)?.[1],
      action: /data-action="([^"]*)"/.exec(tr)?.[1],
    }));
    expect("done rows exist", rows.some((r) => r.kind === "done"), true);
    expect("sent-to-person rows", rows.filter((r) => r.kind === "sent-to-person").map((r) => r.action), ["SUBMITTED"]);
    expect("refused rows", rows.filter((r) => r.kind === "refused").map((r) => r.action), ["SCOPE"]);
    return "activity page: done, sent-to-person and refused rows";
  }],
];

async function main() {
  let n = 0;
  try {
    await client.connect(transport);
    for (const [wanted, step] of steps) {
      n += 1;
      try {
        console.log(`ok ${n} ${scrub(await step())}`);
      } catch (error) {
        console.log(scrub(`FAILED ${n} ${wanted}. ${error instanceof Error ? error.message : error}`));
        process.exitCode = 1;
        break;
      }
    }
    if (!process.exitCode) console.log(`replay passed: ${n} steps`);
  } catch (error) {
    console.error(scrub(`replay: the MCP server did not start: ${error instanceof Error ? error.message : error}`));
    process.exitCode = 1;
  } finally {
    await client.close();
    if (process.exitCode && mcpLog) console.error(scrub(mcpLog.trim()));
  }
}

void main();
