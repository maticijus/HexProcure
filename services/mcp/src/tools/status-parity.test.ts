import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it, expect } from "vitest";
import * as reads from "./reads.js";
import * as contracts from "./contracts.js";
import * as requisitions from "./requisitions.js";
import { connectTo } from "../fake-api.test-support.js";

// Contract test: the app's own files are read as text (no import of app code, no drizzle in this package).
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");
const read = (rel: string) => {
  // A missing app file fails the test; it never skips.
  return readFileSync(resolve(ROOT, rel), "utf8");
};
const quoted = (s: string) => [...s.matchAll(/"([A-Z_]+)"/g)].map((m) => m[1]);
const must = (m: RegExpMatchArray | null, what: string) => {
  if (!m) throw new Error(`parser cannot find ${what}`);
  const found = quoted(m[1]);
  if (found.length === 0) throw new Error(`parser found no values for ${what}`);
  return found;
};
const pgEnum = (name: string) => must(read("src/lib/db/schema.ts").match(new RegExp(`pgEnum\\(\\s*"${name}"\\s*,\\s*\\[([^\\]]*)\\]`)), `pgEnum ${name}`);
const nextActions = () => must(read("src/domain/request-status.ts").match(/export type NextAction\s*=([^;]*);/), "NextAction");
const contractStatuses = () => {
  const src = read("src/domain/contracts.ts");
  const stored = must(src.match(/STORED_STATUSES\s*=\s*\[([^\]]*)\]/), "STORED_STATUSES");
  const computed = must(src.match(/export type EffectiveStatus\s*=([^;]*);/), "EffectiveStatus");
  return [...new Set([...stored, ...computed])];
};
const same = (a: readonly string[] | undefined, b: readonly string[]) => expect([...(a ?? [])].sort()).toEqual([...b].sort());

async function toolEnum(tool: string) {
  const { client } = await connectTo({});
  const t = (await client.listTools()).tools.find((x) => x.name === tool);
  const props = (t?.inputSchema as { properties?: Record<string, { enum?: string[] }> }).properties;
  return props?.status?.enum;
}

describe("MCP status lists against the app", () => {
  it("the requisition filter names every status of the app", async () => {
    same(await toolEnum("list_requisitions"), pgEnum("requisition_status"));
    same(reads.REQUISITION_STATUS, pgEnum("requisition_status"));

  });

  it("the invoice filter names every status of the app", async () => {
    same(await toolEnum("list_invoices"), pgEnum("invoice_status"));
    same(reads.INVOICE_STATUS, pgEnum("invoice_status"));

  });

  it("the purchase order and contract filters name every status of the app", async () => {
    same(await toolEnum("list_purchase_orders"), pgEnum("po_status"));
    same(reads.PO_STATUS, pgEnum("po_status"));

    same(await toolEnum("list_contracts"), contractStatuses());
    same(contracts.CONTRACT_STATUS, contractStatuses());

  });

  it("every next action of the app has a hint", () => {
    same(Object.keys(requisitions.NEXT_ACTION_HINT ?? {}), nextActions());
  });
});
