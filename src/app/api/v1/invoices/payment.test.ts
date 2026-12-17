import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db, pool } from "@/lib/db";
import { invoices } from "@/lib/db/schema";
import { SCOPES } from "@/domain/scopes";
import { apiRequest, bearerRequest, idParams, sessionCookie } from "@/lib/testing/api";
import { createApiToken } from "@/lib/services/api-tokens";
import { seedReadFixture } from "@/lib/testing/read-fixture";
import { truncateAll } from "@/lib/testing/seed";
import { legacyToken } from "@/lib/testing/tokens";
import { PATCH as patchTerms, GET as detail } from "./[id]/route";
import { POST as recordPayment, DELETE as undoPayment } from "./[id]/payment/route";
import { POST as create } from "./route";

beforeEach(truncateAll);
afterAll(() => pool.end());

const base = "http://x/api/v1/invoices";

async function approvedInvoice() {
  const f = await seedReadFixture();
  await db.update(invoices).set({ status: "APPROVED" }).where(eq(invoices.id, f.invoice.id));
  return f;
}

describe("payment routes", () => {
  it("FINANCE sets terms, marks paid and undoes it", async () => {
    const f = await approvedInvoice();
    const cookie = await sessionCookie("FINANCE");
    const id = f.invoice.id;

    const terms = await patchTerms(apiRequest(cookie, "PATCH", { issueDate: "2026-12-01", paymentTermsDays: 30 }, `${base}/${id}`), idParams(id));
    expect(terms.status).toBe(200);
    expect(await terms.json()).toMatchObject({ issueDate: "2026-12-01", dueDate: "2026-12-31", paymentTermsDays: 30, paymentStatus: "UNPAID" });

    const paid = await recordPayment(apiRequest(cookie, "POST", { paidOn: "2026-12-05" }, `${base}/${id}/payment`), idParams(id));
    expect(paid.status).toBe(200);
    expect(await paid.json()).toMatchObject({ paymentStatus: "PAID", paidOn: "2026-12-05" });
    const again = await recordPayment(apiRequest(cookie, "POST", { paidOn: "2026-12-05" }, `${base}/${id}/payment`), idParams(id));
    expect(again.status).toBe(409);

    const undone = await undoPayment(apiRequest(cookie, "DELETE", undefined, `${base}/${id}/payment`), idParams(id));
    expect(undone.status).toBe(200);
    const read = await detail(apiRequest(cookie, "GET", undefined, `${base}/${id}`), idParams(id));
    expect(await read.json()).toMatchObject({ paymentStatus: "UNPAID", paidOn: null, dueDate: "2026-12-31" });
  });

  it("a REQUESTER gets 403 on all three, a bad body gets 400, an unknown invoice 404", async () => {
    const f = await approvedInvoice();
    const id = f.invoice.id;
    const requester = await sessionCookie("REQUESTER");
    expect((await patchTerms(apiRequest(requester, "PATCH", { paymentTermsDays: 30 }, `${base}/${id}`), idParams(id))).status).toBe(403);
    expect((await recordPayment(apiRequest(requester, "POST", { paidOn: "2026-12-05" }, `${base}/${id}/payment`), idParams(id))).status).toBe(403);
    expect((await undoPayment(apiRequest(requester, "DELETE", undefined, `${base}/${id}/payment`), idParams(id))).status).toBe(403);

    const finance = await sessionCookie("FINANCE");
    expect((await recordPayment(apiRequest(finance, "POST", {}, `${base}/${id}/payment`), idParams(id))).status).toBe(400);
    expect((await patchTerms(apiRequest(finance, "PATCH", { paymentTermsDays: "30" }, `${base}/${id}`), idParams(id))).status).toBe(400);
    expect((await patchTerms(apiRequest(finance, "PATCH", {}, `${base}/${id}`), idParams(id))).status).toBe(400);
    const missing = crypto.randomUUID();
    expect((await recordPayment(apiRequest(finance, "POST", { paidOn: "2026-12-05" }, `${base}/${missing}/payment`), idParams(missing))).status).toBe(404);
    expect((await recordPayment(apiRequest(finance, "POST", { paidOn: "2026-12-05" }, `${base}/nope/payment`), idParams("nope"))).status).toBe(400);
  });

  it("a scoped token cannot record a payment, set terms or undo one, even with every invoice scope and a FINANCE owner", async () => {
    const f = await approvedInvoice();
    const id = f.invoice.id;
    const { plaintext } = await createApiToken({ name: "bot", userId: f.finance.id, scopes: SCOPES.filter((x) => x !== "jobs:run") });
    for (const res of [
      await recordPayment(bearerRequest(plaintext, "POST", { paidOn: "2026-12-05" }, `${base}/${id}/payment`), idParams(id)),
      await undoPayment(bearerRequest(plaintext, "DELETE", undefined, `${base}/${id}/payment`), idParams(id)),
      await patchTerms(bearerRequest(plaintext, "PATCH", { paymentTermsDays: 30 }, `${base}/${id}`), idParams(id)),
    ]) {
      expect(res.status).toBe(403);
    }
    expect((await db.select().from(invoices).where(eq(invoices.id, id)))[0]).toMatchObject({ paymentStatus: "UNPAID", paidOn: null, paymentTermsDays: null });
  });

  it("a legacy:full token cannot set terms, record a payment or undo one, even with a FINANCE owner", async () => {
    const f = await approvedInvoice();
    const id = f.invoice.id;
    const { plaintext } = await legacyToken(f.finance.id);
    for (const res of [
      await patchTerms(bearerRequest(plaintext, "PATCH", { paymentTermsDays: 30 }, `${base}/${id}`), idParams(id)),
      await recordPayment(bearerRequest(plaintext, "POST", { paidOn: "2026-12-05" }, `${base}/${id}/payment`), idParams(id)),
      await undoPayment(bearerRequest(plaintext, "DELETE", undefined, `${base}/${id}/payment`), idParams(id)),
    ]) {
      expect(res.status).toBe(403);
    }
    expect((await db.select().from(invoices).where(eq(invoices.id, id)))[0]).toMatchObject({ paymentStatus: "UNPAID", paidOn: null, paymentTermsDays: null });

    await db.update(invoices).set({ paymentStatus: "PAID", paidOn: "2026-12-05" }).where(eq(invoices.id, id));
    expect((await undoPayment(bearerRequest(plaintext, "DELETE", undefined, `${base}/${id}/payment`), idParams(id))).status).toBe(403);
    expect((await db.select().from(invoices).where(eq(invoices.id, id)))[0].paymentStatus).toBe("PAID");
  });

  it("POST /invoices accepts the terms", async () => {
    const f = await seedReadFixture();
    const cookie = await sessionCookie("FINANCE");
    const res = await create(
      apiRequest(cookie, "POST", {
        supplierId: f.supplier.id,
        purchaseOrderId: f.po.id,
        number: "INV-T",
        issueDate: "2026-12-01",
        paymentTermsDays: 14,
        lines: [{ poLineId: f.line.id, quantity: 1, unitPriceMinor: 1000 }],
      }, base),
    );
    expect(res.status).toBe(201);
    const { id } = await res.json();
    expect((await db.select().from(invoices).where(eq(invoices.id, id)))[0]).toMatchObject({ issueDate: "2026-12-01", dueDate: "2026-12-15", paymentTermsDays: 14 });
  });

  it("a token cannot set terms at create, even a FINANCE-owned one; it can still create without terms", async () => {
    const f = await seedReadFixture();
    const { plaintext } = await createApiToken({ name: "bot", userId: f.finance.id, scopes: ["invoices:write", "invoices:read"] });
    const body = (extra: Record<string, unknown>) => ({
      supplierId: f.supplier.id,
      purchaseOrderId: f.po.id,
      number: `INV-${Math.random()}`,
      lines: [{ poLineId: f.line.id, quantity: 1, unitPriceMinor: 1000 }],
      ...extra,
    });
    const refused = await create(bearerRequest(plaintext, "POST", body({ paymentTermsDays: 30 }), base));
    expect(refused.status).toBe(403);
    expect((await create(bearerRequest(plaintext, "POST", body({}), base))).status).toBe(201);
  });

  it("a REQUESTER session gets 403 for terms at create", async () => {
    const f = await seedReadFixture();
    const res = await create(
      apiRequest(await sessionCookie("REQUESTER"), "POST", {
        supplierId: f.supplier.id,
        purchaseOrderId: f.po.id,
        number: "INV-R",
        issueDate: "2026-12-01",
        lines: [{ poLineId: f.line.id, quantity: 1, unitPriceMinor: 1000 }],
      }, base),
    );
    expect(res.status).toBe(403);
  });
});
