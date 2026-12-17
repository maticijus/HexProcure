import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { eq } from "drizzle-orm";
import { db, pool } from "@/lib/db";
import { invoices } from "@/lib/db/schema";
import { truncateAll } from "@/lib/testing/seed";
import { seedReadFixture } from "@/lib/testing/read-fixture";
import { legacyToken } from "@/lib/testing/tokens";
import { SESSION_COOKIE } from "@/lib/auth";
import { startSession } from "@/lib/services/sessions";
import { GET as list, POST as create } from "./route";
import { GET as detail } from "./[id]/route";

beforeEach(truncateAll);
afterAll(() => pool.end());

const ctx = (id: string) => ({ params: Promise.resolve({ id }) });

describe("GET /api/v1/invoices", () => {
  it("lists with totals in the PO currency, filtered by status", async () => {
    const f = await seedReadFixture();
    const res = await list(new Request("http://x/i", { headers: f.auth }));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      invoices: [{ id: f.invoice.id, number: "INV-1", status: "EXCEPTION", currency: "EUR", totalMinor: 3000 }],
    });
    const miss = await list(new Request("http://x/i?status=APPROVED", { headers: f.auth }));
    expect((await miss.json()).invoices).toHaveLength(0);
  });

  it("rejects bad filters with 400 and missing auth with 403", async () => {
    const f = await seedReadFixture();
    expect((await list(new Request("http://x/i?status=NOPE", { headers: f.auth }))).status).toBe(400);
    expect((await list(new Request("http://x/i"))).status).toBe(403);
  });

  it("returns lines and the match exceptions", async () => {
    const f = await seedReadFixture();
    const res = await detail(new Request("http://x", { headers: f.auth }), ctx(f.invoice.id));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      number: "INV-1",
      status: "EXCEPTION",
      totalMinor: 3000,
      exceptions: [{ type: "QUANTITY_MISMATCH", detail: "3 > 2" }],
      lines: [{ poLineId: f.line.id, quantity: 3, unitPriceMinor: 1000, amountMinor: null, lineTotalMinor: 3000 }],
    });
  });

  it("detail: 404 unknown, 400 malformed, 403 unauthenticated", async () => {
    const f = await seedReadFixture();
    expect((await detail(new Request("http://x", { headers: f.auth }), ctx(crypto.randomUUID()))).status).toBe(404);
    expect((await detail(new Request("http://x", { headers: f.auth }), ctx("nope"))).status).toBe(400);
    expect((await detail(new Request("http://x"), ctx(f.invoice.id))).status).toBe(403);
  });
});

describe("tax fields on /api/v1/invoices", () => {
  it("list and detail carry tax figures, null when the rate is unknown", async () => {
    const f = await seedReadFixture();
    const res = await list(new Request("http://x/i", { headers: f.auth }));
    expect((await res.json()).invoices[0]).toMatchObject({
      totalMinor: 3000,
      taxMinor: null,
      grossMinor: null,
      statedTaxMinor: null,
      taxDifferenceMinor: null,
    });
    const d = await (await detail(new Request("http://x", { headers: f.auth }), ctx(f.invoice.id))).json();
    expect(d.lines[0]).toMatchObject({ taxRateBps: null, lineTaxMinor: null });
  });

  const post = async (f: Awaited<ReturnType<typeof seedReadFixture>>, body: Record<string, unknown>) =>
    create(
      new Request("http://x/i", {
        method: "POST",
        headers: { authorization: `Bearer ${(await legacyToken(f.finance.id)).plaintext}`, "content-type": "application/json" },
        body: JSON.stringify({ supplierId: f.supplier.id, purchaseOrderId: f.po.id, number: "INV-T", ...body }),
      }),
    );

  it("POST stores rates and the stated tax, and the detail reads them back", async () => {
    const f = await seedReadFixture();
    const res = await post(f, {
      statedTaxMinor: 570,
      lines: [{ poLineId: f.line.id, quantity: 3, unitPriceMinor: 1000, taxRateBps: 1900 }],
    });
    expect(res.status).toBe(201);
    const { id } = await res.json();
    const d = await (await detail(new Request("http://x", { headers: f.auth }), ctx(id))).json();
    expect(d).toMatchObject({ totalMinor: 3000, taxMinor: 570, grossMinor: 3570, statedTaxMinor: 570, taxDifferenceMinor: 0 });
  });

  it("POST rejects a bad rate or stated tax with 400", async () => {
    const f = await seedReadFixture();
    const line = { poLineId: f.line.id, quantity: 1, unitPriceMinor: 1000 };
    expect((await post(f, { lines: [{ ...line, taxRateBps: 10001 }] })).status).toBe(400);
    expect((await post(f, { lines: [{ ...line, taxRateBps: 12.5 }] })).status).toBe(400);
    expect((await post(f, { statedTaxMinor: -1, lines: [line] })).status).toBe(400);
    expect((await post(f, { statedTaxMinor: 2147483648, lines: [line] })).status).toBe(400);
  });

  it("an amountMinor above the integer limit answers 400", async () => {
    const f = await seedReadFixture();
    const res = await post(f, { lines: [{ poLineId: f.line.id, quantity: 1, unitPriceMinor: 1000, amountMinor: 2147483648 }] });
    expect(res.status).toBe(400);
    expect((await res.json()).error.message).toContain("amountMinor");
  });
});

describe("POST /api/v1/invoices without a purchase order", () => {
  it("passes currency, description and cost center through and answers MATCHED", async () => {
    const f = await seedReadFixture();
    const token = await legacyToken(f.finance.id);
    const send = async (auth: Record<string, string>, body: Record<string, unknown>) =>
      create(new Request("http://x/i", { method: "POST", headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify(body) }));
    const body = {
      supplierId: f.supplier.id,
      currency: "EUR",
      issueDate: `${f.yearMonth}-10`,
      number: "NP-API",
      lines: [{ description: "Audit", quantity: 1, unitPriceMinor: 900, costCenterId: f.cc.id }],
    };

    // Create-time dates are session only, so no token can enter such an invoice.
    expect((await send({ authorization: `Bearer ${token.plaintext}` }, body)).status).toBe(403);

    const res = await send({ cookie: `${SESSION_COOKIE}=${await startSession(f.finance.id)}` }, body);
    expect(res.status).toBe(201);
    const created = await res.json();
    expect(created).toMatchObject({ status: "MATCHED", number: "NP-API" });
    const d = await (await detail(new Request("http://x", { headers: f.auth }), ctx(created.id))).json();
    expect(d).toMatchObject({ purchaseOrderId: null, currency: "EUR", lines: [{ description: "Audit", costCenterId: f.cc.id }] });
  });
});

describe("POST /api/v1/invoices with a credit note", () => {
  it("passes kind and creditedInvoiceId through and reads them back", async () => {
    const f = await seedReadFixture();
    await db.update(invoices).set({ status: "APPROVED" }).where(eq(invoices.id, f.invoice.id));
    const cookie = `${SESSION_COOKIE}=${await startSession(f.finance.id)}`;
    const res = await create(
      new Request("http://x/i", {
        method: "POST",
        headers: { cookie, "content-type": "application/json" },
        body: JSON.stringify({
          kind: "CREDIT_NOTE",
          creditedInvoiceId: f.invoice.id,
          supplierId: f.supplier.id,
          number: "CN-API",
          lines: [{ poLineId: f.line.id, quantity: 1, unitPriceMinor: 1000 }],
        }),
      }),
    );
    expect(res.status).toBe(201);
    const { id } = await res.json();
    const d = await (await detail(new Request("http://x", { headers: f.auth }), ctx(id))).json();
    expect(d).toMatchObject({ kind: "CREDIT_NOTE", creditedInvoiceId: f.invoice.id, creditedInvoiceNumber: "INV-1", paymentStatus: null });
  });
});
