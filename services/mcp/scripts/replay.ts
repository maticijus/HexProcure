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
const TIMEOUT_MS = 15_000;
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

/** One HTTP call with a time limit for the whole answer, so a server that hangs ends the run. */
async function http(path: string, headers: Record<string, string>, body?: Json) {
  try {
    const res = await fetch(`${base}${path}`, {
      method: body ? "POST" : "GET",
      headers: { ...headers, ...(body && { "content-type": "application/json" }) },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    return { status: res.status, cookies: res.headers.getSetCookie(), text: await res.text() };
  } catch (error) {
    const { name, message } = error as Error;
    throw new Error(`${path.split("?")[0]}: ${name === "TimeoutError" ? `the app did not answer in ${TIMEOUT_MS / 1000} s` : message}`);
  }
}

async function signIn(email: string) {
  const res = await http("/api/v1/auth/login", { origin: base }, { email, password });
  expect(`sign-in of ${email}`, res.status, 200);
  // the page is read in English, whatever HEXPROCURE_LOCALE says
  const cookie = [...res.cookies.map((c) => c.split(";")[0]), "hexprocure_locale=en"].join("; ");
  /** A call of a signed-in person: the cookie, never a token. */
  return (path: string, body?: Json) => http(path, { cookie, origin: base }, body);
}
type Person = Awaited<ReturnType<typeof signIn>>;

async function read(person: Person, path: string): Promise<Json> {
  const res = await person(path);
  expect(`GET ${path.split("?")[0]}`, res.status, 200);
  return JSON.parse(res.text) as Json;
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

/** 150 EUR are left after the two orders, and a requisition that waits for a person takes nothing of it. */
async function waits(n: number, totalMinor: number, reason: string) {
  const { id, result } = await buy(n, totalMinor);
  expect("outcome", result.outcome, "WAITING_FOR_HUMAN_APPROVAL");
  expect("auto_approval_reason", result.auto_approval_reason, reason);
  const status = await tool("get_request_status", { requisition_id: id });
  expect("requisition status", status.status, "SUBMITTED");
  expect("purchase order", status.purchaseOrder, null);
  expect("remaining today", (await tool("whoami")).autoApprove?.remainingTodayMinor, 15_000);
  return id;
}

let ada: Person;
const bought: string[] = [];
let overOrder = "";
let overDay = "";
let approvalId = "";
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
    bought.push(await ordered(1, 40_000));
    return "400 EUR: auto-approved, ORDERED with a purchase order";
  }],
  ["a 450 EUR requisition ends ORDERED with a purchase order", async () => {
    bought.push(await ordered(2, 45_000));
    return "450 EUR: auto-approved, ORDERED with a purchase order";
  }],
  ["a 600 EUR requisition waits for a person, names OVER_ORDER_LIMIT and leaves 150 EUR for today", async () => {
    overOrder = await waits(3, 60_000, "OVER_ORDER_LIMIT");
    return "600 EUR: not ordered, waiting for a person, reason OVER_ORDER_LIMIT; whoami: 150 EUR left today";
  }],
  ["a 300 EUR requisition waits for a person and names OVER_DAILY_LIMIT", async () => {
    overDay = await waits(4, 30_000, "OVER_DAILY_LIMIT");
    return "300 EUR: not ordered, waiting for a person, reason OVER_DAILY_LIMIT";
  }],
  ["the agent token may not approve: 403, the endpoint is closed to it", async () => {
    const approvals = (await tool("get_requisition", { id: overDay })).approvals as Json[];
    expect("open approvals", approvals.length, 1);
    approvalId = approvals[0].id;
    const res = await http(`/api/v1/approvals/${approvalId}/decide`, { authorization: `Bearer ${token}` }, { decision: "approve" });
    expect("status of the approval with the agent token", res.status, 403);
    // every 403 has the code FORBIDDEN; the message tells the scope check from the rules of the approval itself
    expect("error of the approval with the agent token", JSON.parse(res.text).error, { code: "FORBIDDEN", message: "Token cannot call this endpoint" });
    return "the agent token tried to approve: 403, a token cannot call this endpoint";
  }],
  ["Max, a manager, signs in and approves: 200", async () => {
    const max = await signIn("max@hexprocure.dev");
    const res = await max(`/api/v1/approvals/${approvalId}/decide`, { decision: "approve" });
    expect("status of the approval by Max", res.status, 200);
    return "Max signed in and approved the 300 EUR: 200";
  }],
  ["get_request_status shows APPROVED", async () => {
    expect("requisition status", (await tool("get_request_status", { requisition_id: overDay })).status, "APPROVED");
    return "get_request_status: APPROVED";
  }],
  ["the audit log tells apart what the token did and what Max did", async () => {
    ada = await signIn("admin@hexprocure.dev");
    const agents = ((await read(ada, "/api/v1/auth/tokens")).tokens as Json[]).filter((t) => t.kind === "agent");
    expect("agent tokens", agents.length, 1);
    tokenId = agents[0].id;
    const byToken = (await read(ada, `/api/v1/audit-log?tokenId=${tokenId}&limit=100`)).items as Json[];
    const auto = byToken.filter((r) => r.action === "REQUISITION_AUTO_APPROVED").map((r) => r.entityId);
    expect("auto-approved requisitions of the token", auto.sort(), [...bought].sort());
    const sent = byToken
      .filter((r) => r.action === "SUBMITTED")
      .map((r) => ({ id: r.entityId, reason: /\breason: (\w+)/.exec(r.detail.autoApproval ?? "")?.[1] }))
      .filter((r) => r.reason);
    expect("SUBMITTED rows that name a reason", sent.map((r) => `${r.id} ${r.reason}`).sort(), [`${overOrder} OVER_ORDER_LIMIT`, `${overDay} OVER_DAILY_LIMIT`].sort());
    expect("APPROVED rows of the token", byToken.filter((r) => r.action === "APPROVED").length, 0);
    const approved = ((await read(ada, "/api/v1/audit-log?action=APPROVED&entityType=requisition&limit=100")).items as Json[])
      .filter((r) => [...bought, overOrder, overDay].includes(r.entityId));
    expect("approvals by a person", approved.map((r) => ({ id: r.entityId, actor: r.actor, token: r.via })), [{ id: overDay, actor: "Max Manager", token: null }]);
    return "audit log: by the token 2 auto-approvals and 2 submits that went to a person (OVER_ORDER_LIMIT, OVER_DAILY_LIMIT); by Max 1 approval, with no token";
  }],
  ["the activity API shows one refused row, code SCOPE, count 1", async () => {
    const refused = (await read(ada, `/api/v1/auth/tokens/${tokenId}/activity`)).refused.items as Json[];
    expect("refused rows", refused.length, 1);
    expect("status of the refused row", refused[0].status, 403);
    expect("code of the refused row", refused[0].code, "SCOPE");
    expect("count of the refused row", refused[0].count, 1);
    expect("call of the refused row", `${refused[0].method} ${refused[0].route}`, "POST /approvals/:id/decide");
    expect("record of the refused row", refused[0].entityId, approvalId);
    return "activity API: 1 refused row, POST /approvals/:id/decide, code SCOPE, count 1";
  }],
  ["the activity page holds the auto-approved, sent-to-person and refused rows", async () => {
    const page = await ada(`/admin/agent-tokens/${tokenId}`);
    expect("status of the page", page.status, 200);
    expect("the page is the activity page", page.text.includes('data-testid="agent-activity"'), true);
    const rows = [...page.text.matchAll(/<tr [^>]*data-testid="activity-row".*?<\/tr>/gs)].map(([tr]) => ({
      kind: /data-kind="([^"]*)"/.exec(tr)?.[1],
      action: /data-action="([^"]*)"/.exec(tr)?.[1],
      id: /href="\/requisitions\/([^"]*)"/.exec(tr)?.[1],
      reason: /data-testid="sent-to-person-reason"[^>]*>([^<]*)</.exec(tr)?.[1],
    }));
    const auto = rows.filter((r) => r.kind === "done" && r.action === "REQUISITION_AUTO_APPROVED").map((r) => r.id);
    expect("auto-approved rows", auto.sort(), [...bought].sort());
    const sent = rows.filter((r) => r.kind === "sent-to-person").map((r) => `${r.action} ${r.id} ${r.reason}`);
    expect("sent-to-person rows", sent.sort(), [
      `SUBMITTED ${overOrder} Sent to a person: the total is over the limit per order`,
      `SUBMITTED ${overDay} Sent to a person: the total would take the last 24 hours over the daily limit`,
    ].sort());
    expect("refused rows", rows.filter((r) => r.kind === "refused").map((r) => r.action), ["SCOPE"]);
    return "activity page: 2 auto-approved rows, 2 sent-to-person rows with their reasons, 1 refused row";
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
    console.log(scrub(`FAILED 0 the MCP server starts. ${error instanceof Error ? error.message : error}`));
    process.exitCode = 1;
  } finally {
    await client.close();
    if (process.exitCode && mcpLog) console.error(scrub(mcpLog.trim().split("\n").slice(-30).join("\n")));
  }
}

void main();
