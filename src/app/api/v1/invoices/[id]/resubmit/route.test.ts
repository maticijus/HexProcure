import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { eq } from "drizzle-orm";
import { db, pool } from "@/lib/db";
import { invoices, users } from "@/lib/db/schema";
import { SESSION_COOKIE } from "@/lib/auth";
import { startSession } from "@/lib/services/sessions";
import { apiRequest, bearerRequest, idParams, sessionCookie } from "@/lib/testing/api";
import { seedOrg, truncateAll } from "@/lib/testing/seed";
import { legacyToken } from "@/lib/testing/tokens";
import { createInvoice } from "@/lib/services/p2p";
import { rejectInvoice } from "@/lib/services/p2p/invoice-reject";
import { runWithToken } from "@/lib/services/actor-context";
import { POST } from "./route";

beforeEach(truncateAll);
afterAll(() => pool.end());

/** Entered by fiona, rejected by an admin. */
async function rejectedInvoice() {
  const s = await seedOrg();
  const body = (number: string) => ({
    supplierId: s.supplier.id,
    number,
    currency: "EUR",
    issueDate: `${s.yearMonth}-15`,
    lines: [{ description: "Consulting", quantity: 1, unitPriceMinor: 80_000, costCenterId: s.cc.id }],
  });
  const inv = await runWithToken(null, () => createInvoice(body("NP-1"), s.finance.id));
  const [admin] = await db.insert(users).values({ name: "Ada", email: `ada-${crypto.randomUUID()}@hex.test`, role: "ADMIN" }).returning();
  await runWithToken(null, () => rejectInvoice(inv.id, { reason: "wrong price" }, admin.id));
  const fionaCookie = `${SESSION_COOKIE}=${await startSession(s.finance.id)}`;
  return { s, inv, body, fionaCookie };
}

describe("POST /invoices/:id/resubmit", () => {
  it("POST /invoices/:id/resubmit refuses every API token, legacy:full included", async () => {
    const { s, inv, body } = await rejectedInvoice();
    const token = await legacyToken(s.finance.id);
    const response = await POST(bearerRequest(token.plaintext, "POST", body("NP-2")), idParams(inv.id));
    expect(response.status).toBe(403);
    expect((await response.json()).error.message).toContain("session");
    const [row] = await db.select().from(invoices).where(eq(invoices.id, inv.id));
    expect(row.status).toBe("REJECTED");
  });

  it("POST /invoices/:id/resubmit answers 403 to another FINANCE user", async () => {
    const { inv, body } = await rejectedInvoice();
    const other = await sessionCookie("FINANCE");
    expect((await POST(apiRequest(other, "POST", body("NP-2")), idParams(inv.id))).status).toBe(403);
    const admin = await sessionCookie("ADMIN");
    expect((await POST(apiRequest(admin, "POST", body("NP-2")), idParams(inv.id))).status).toBe(403);
    expect((await POST(apiRequest(null, "POST", body("NP-2")), idParams(inv.id))).status).toBe(403);
    const [row] = await db.select().from(invoices).where(eq(invoices.id, inv.id));
    expect(row.status).toBe("REJECTED");
  });

  it("answers 200 with the new status, 400 for a bad body or id, 409 for a second resubmit, 404 for an unknown id", async () => {
    const { inv, body, fionaCookie } = await rejectedInvoice();
    expect((await POST(apiRequest(fionaCookie, "POST", { number: "x" }), idParams(inv.id))).status).toBe(400);
    expect((await POST(apiRequest(fionaCookie, "POST", "null"), idParams(inv.id))).status).toBe(400);
    expect((await POST(apiRequest(fionaCookie, "POST", body("NP-2")), idParams("not-a-uuid"))).status).toBe(400);
    expect((await POST(apiRequest(fionaCookie, "POST", body("NP-2")), idParams(crypto.randomUUID()))).status).toBe(404);
    const ok = await POST(apiRequest(fionaCookie, "POST", body("NP-2")), idParams(inv.id));
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ id: inv.id, status: "MATCHED", number: "NP-2" });
    expect((await POST(apiRequest(fionaCookie, "POST", body("NP-3")), idParams(inv.id))).status).toBe(409);
  });

  it("answers 400 with the field to a supplier, order, currency or number that is not a string and to an unknown kind", async () => {
    const { inv, body, fionaCookie } = await rejectedInvoice();
    const bad: [string, Record<string, unknown>][] = [
      ["supplierId", { supplierId: 123 }],
      ["supplierId", { supplierId: {} }],
      ["purchaseOrderId", { purchaseOrderId: 7 }],
      ["currency", { currency: 5 }],
      ["number", { number: 5 }],
      ["kind", { kind: "GARBAGE" }],
    ];
    for (const [field, patch] of bad) {
      const response = await POST(apiRequest(fionaCookie, "POST", { ...body("NP-2"), ...patch }), idParams(inv.id));
      expect({ field, status: response.status }).toEqual({ field, status: 400 });
      expect((await response.json()).error).toMatchObject({ code: "VALIDATION", message: expect.stringContaining(field) });
      const [row] = await db.select().from(invoices).where(eq(invoices.id, inv.id));
      expect(row.status).toBe("REJECTED");
    }
  });

  it("refuses 501 lines, takes 500, and says that a numeric number must be a string", async () => {
    const { inv, body, fionaCookie } = await rejectedInvoice();
    const lines = (count: number) => Array.from({ length: count }, () => body("NP-2").lines[0]);
    const send = (patch: Record<string, unknown>) => POST(apiRequest(fionaCookie, "POST", { ...body("NP-2"), ...patch }), idParams(inv.id));
    const over = await send({ lines: lines(501) });
    expect(over.status).toBe(400);
    expect((await over.json()).error.message).toBe("an invoice takes at most 500 lines");
    const numeric = await send({ number: 5 });
    expect((await numeric.json()).error.message).toBe("number must be a string");
    expect((await send({ lines: lines(500) })).status).toBe(200);
  });

  it("does not report another unique violation as a taken number", async () => {
    const { inv, body, fionaCookie } = await rejectedInvoice();
    const other = await runWithToken(null, async () => {
      const [row] = await db.select().from(invoices).where(eq(invoices.id, inv.id));
      return createInvoice({ ...body("NP-OTHER"), statedTaxMinor: 7 }, row.createdByUserId!);
    });
    await pool.query("CREATE UNIQUE INDEX t4_probe_uq ON invoices (stated_tax_minor)");
    try {
      const res = await POST(apiRequest(fionaCookie, "POST", { ...body("NP-2"), statedTaxMinor: other.statedTaxMinor }), idParams(inv.id));
      expect((await res.json()).error.code).toBe("INTERNAL");
    } finally {
      await pool.query("DROP INDEX t4_probe_uq");
    }
    const taken = await POST(apiRequest(fionaCookie, "POST", body("NP-OTHER")), idParams(inv.id));
    expect((await taken.json()).error.message).toBe("Another open document of this supplier has this number");
  });
});
