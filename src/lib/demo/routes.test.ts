import { readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { DEMO_DENY } from "./mode";

const API = path.resolve(__dirname, "../../app/api/v1");
const MUTATING = ["POST", "PUT", "PATCH", "DELETE"];

// Every mutating route a demo visitor may call. A new route goes here or on the deny list in mode.ts.
// A line whose route file is absent is fine.
const ALLOW = `
POST approval-rules/*/archive
POST approvals/*/decide
DELETE attachments/*
POST auth/login
POST auth/logout
POST budgets/*/archive
POST categories
POST categories/*/archive
POST categories/*/suppliers
POST categories/import
POST categories/starter
POST cost-centers/*/archive
POST cost-centers/import
POST invoice-rules/active
DELETE invoice-rules/active
POST invoice-rules/active/reset
PATCH invoice-rules/active/rules/*
POST invoice-rules/active/rules/*/reset
POST invoices
PATCH invoices/*
POST invoices/*/approve
POST invoices/*/match
POST invoices/*/payment
DELETE invoices/*/payment
POST invoices/*/reject
POST invoices/*/resubmit
POST invoices/*/void
POST invoices/import
POST locale
POST order-templates
POST order-templates/run
POST payment-files
POST payment-files/*/cancel
POST payment-files/*/items/*/release
POST payment-files/*/sent
POST purchase-orders/*/cancel
POST purchase-orders/*/receipts
POST requisitions
PATCH requisitions/*
POST requisitions/*/cancel
POST requisitions/*/order
POST requisitions/*/submit
POST requisitions/*/withdraw
POST rfqs
PATCH rfqs/*
POST rfqs/*/award
POST rfqs/*/cancel
POST rfqs/*/close
POST rfqs/*/quotes
POST rfqs/*/quotes/*/withdraw
POST rfqs/*/send
POST suppliers/*/archive
PUT suppliers/*/bank-details
POST suppliers/*/bank-details/confirm
POST suppliers/import
POST approval-rules
PATCH approval-rules/*
POST budgets
PATCH budgets/*
PATCH categories/*
POST contracts
PATCH contracts/*
DELETE contracts/*
POST contracts/*/activate
POST contracts/*/renew
POST contracts/*/terminate
POST cost-centers
PATCH cost-centers/*
POST suppliers
PATCH suppliers/*
`.trim().split("\n").map((line) => line.replace(" ", " /api/v1/"));

// GET routes that do more than read. The table cannot tell from the outside, so a new one is written here by hand.
const GET_WITH_EFFECT = ["GET /api/v1/integrations/qbo/connect", "GET /api/v1/integrations/qbo/callback"];

const files = readdirSync(API, { recursive: true, encoding: "utf8" }).filter((f) => /(^|\/)route\.tsx?$/.test(f));

async function routes() {
  const found: string[] = [];
  for (const file of files) {
    const route = (await import(/* @vite-ignore */ path.join(API, file))) as Record<string, unknown>;
    const url = `/api/v1/${path.dirname(file)}`.replace(/\[[^\]]+\]/g, "*");
    found.push(...Object.keys(route).filter((k) => [...MUTATING, "GET", "HEAD", "OPTIONS"].includes(k)).map((method) => `${method} ${url}`));
  }
  return found;
}

const denied = DEMO_DENY.map(([method, url]) => `${method} ${url}`);

describe("demo deny list against the route files", () => {
  it("every mutating route is refused or written down as allowed", async () => {
    // an exported HEAD or OPTIONS handler is on neither list, so it fails here too
    const mutating = (await routes()).filter((r) => !r.startsWith("GET "));
    expect(mutating.length).toBeGreaterThan(50);
    expect(mutating.filter((r) => !denied.includes(r) && !ALLOW.includes(r))).toEqual([]);
  });

  it("every deny line names a route that exists, and no route is on both lists", async () => {
    const all = await routes();
    expect(denied.filter((r) => !all.includes(r))).toEqual([]);
    expect(denied.filter((r) => ALLOW.includes(r))).toEqual([]);
  });

  it("refuses every GET that does more than read", () => {
    expect(denied.filter((r) => r.startsWith("GET ")).sort()).toEqual([...GET_WITH_EFFECT].sort());
  });
});
