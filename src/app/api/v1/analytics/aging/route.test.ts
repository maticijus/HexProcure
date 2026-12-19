import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { db, pool } from "@/lib/db";
import { invoiceLines, invoices, suppliers } from "@/lib/db/schema";
import { apiRequest, bearerRequest, sessionCookie } from "@/lib/testing/api";
import { createApiToken } from "@/lib/services/api-tokens";
import { seedOrg, truncateAll } from "@/lib/testing/seed";
import { GET } from "./route";

let org: Awaited<ReturnType<typeof seedOrg>>;
beforeEach(async () => {
  await truncateAll();
  org = await seedOrg();
});
afterAll(async () => {
  await pool.end();
});

const url = (q = "") => `http://x/api/v1/analytics/aging${q}`;

async function openInvoice(supplierName: string, net: number) {
  const [s] = await db.insert(suppliers).values({ name: supplierName }).returning();
  const [inv] = await db
    .insert(invoices)
    .values({ supplierId: s.id, currency: "EUR", number: `N-${supplierName}-${net}`, status: "APPROVED", dueDate: "2020-01-01", statedTaxMinor: 0 })
    .returning();
  await db.insert(invoiceLines).values({ invoiceId: inv.id, quantity: 1, unitPriceMinor: net });
}

describe("GET /api/v1/analytics/aging", () => {
  it("only FINANCE and ADMIN read the aging report", async () => {
    for (const role of ["FINANCE", "ADMIN"] as const) {
      const res = await GET(apiRequest(await sessionCookie(role), "GET", undefined, url()));
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ truncated: false, currencies: [] });
    }
    for (const role of ["REQUESTER", "MANAGER"] as const) {
      expect((await GET(apiRequest(await sessionCookie(role), "GET", undefined, url()))).status).toBe(403);
    }
  });

  it("a token needs analytics:read and a FINANCE or ADMIN owner", async () => {
    const mint = (userId: string, scopes: string[]) =>
      createApiToken({ name: "t", userId, kind: "agent", agentLabel: "Bot", scopes }).then((r) => r.plaintext);
    expect((await GET(bearerRequest(await mint(org.finance.id, ["analytics:read"]), "GET", undefined, url()))).status).toBe(200);
    expect((await GET(bearerRequest(await mint(org.finance.id, ["requisitions:read"]), "GET", undefined, url()))).status).toBe(403);
    expect((await GET(bearerRequest(await mint(org.requester.id, ["analytics:read"]), "GET", undefined, url()))).status).toBe(403);
  });

  it("the aging JSON answer is not cached", async () => {
    const res = await GET(apiRequest(await sessionCookie("FINANCE"), "GET", undefined, url()));
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("rejects any format other than csv with 400, json included", async () => {
    const cookie = await sessionCookie("FINANCE");
    for (const q of ["?format=xml", "?format=json", "?format="]) {
      expect((await GET(apiRequest(cookie, "GET", undefined, url(q)))).status).toBe(400);
    }
  });

  it("a supplier named TOTAL is not mistaken for the currency total line", async () => {
    await openInvoice("TOTAL", 100);
    const res = await GET(apiRequest(await sessionCookie("FINANCE"), "GET", undefined, url("?format=csv")));
    const lines = (await res.text()).trimEnd().split("\n");
    expect(lines.slice(1).map((l) => l.split(",").slice(0, 2).join(","))).toEqual(["EUR,TOTAL", "EUR,"]);
  });

  it("the CSV has one line per supplier and a total per currency", async () => {
    await openInvoice("Acme", 12_345);
    await openInvoice("Beta", 5);
    const res = await GET(apiRequest(await sessionCookie("FINANCE"), "GET", undefined, url("?format=csv")));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/csv; charset=utf-8");
    expect(res.headers.get("content-disposition")).toMatch(/^attachment; filename="aging-\d{4}-\d{2}-\d{2}\.csv"$/);
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("cache-control")).toBe("no-store");
    const lines = (await res.text()).trimEnd().split("\n");
    expect(lines[0]).toBe("currency,supplier,not_due,days_1_30,days_31_60,days_61_90,days_over_90,no_due_date,total,tax_unknown");
    expect(lines.slice(1)).toEqual([
      "EUR,Acme,0.00,0.00,0.00,0.00,123.45,0.00,123.45,false",
      "EUR,Beta,0.00,0.00,0.00,0.00,0.05,0.00,0.05,false",
      "EUR,,0.00,0.00,0.00,0.00,123.50,0.00,123.50,false",
    ]);
  });
});
