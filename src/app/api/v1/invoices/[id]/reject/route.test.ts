import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { eq } from "drizzle-orm";
import { db, pool } from "@/lib/db";
import { invoices } from "@/lib/db/schema";
import { apiRequest, bearerRequest, idParams, sessionCookie } from "@/lib/testing/api";
import { seedOrg, truncateAll } from "@/lib/testing/seed";
import { legacyToken } from "@/lib/testing/tokens";
import { createInvoice } from "@/lib/services/p2p";
import { runWithToken } from "@/lib/services/actor-context";
import { POST } from "./route";
import { POST as approve } from "../approve/route";

beforeEach(truncateAll);
afterAll(() => pool.end());

async function matchedInvoice() {
  const s = await seedOrg();
  // A bearer call in an earlier test leaves its token in the async store on Node 22; create as a session.
  const inv = await runWithToken(null, () => createInvoice(
    {
      supplierId: s.supplier.id,
      number: "NP-1",
      currency: "EUR",
      issueDate: `${s.yearMonth}-15`,
      lines: [{ description: "Consulting", quantity: 1, unitPriceMinor: 10_000, costCenterId: s.cc.id }],
    },
    s.finance.id,
  ));
  return { s, inv };
}

describe("POST /invoices/:id/reject", () => {
  it("every API token is refused on reject, legacy:full included", async () => {
    const { s, inv } = await matchedInvoice();
    const token = await legacyToken(s.manager.id);
    const response = await POST(bearerRequest(token.plaintext, "POST", { reason: "no" }), idParams(inv.id));
    expect(response.status).toBe(403);
    expect((await response.json()).error.message).toContain("session");
    const [row] = await db.select().from(invoices).where(eq(invoices.id, inv.id));
    expect(row.status).toBe("MATCHED");
  });

  it("answers 403 without a session or with a wrong role, 400 for a bad reason, 200 then 409", async () => {
    const { inv } = await matchedInvoice();
    expect((await POST(apiRequest(null, "POST", { reason: "no" }), idParams(inv.id))).status).toBe(403);
    expect((await POST(apiRequest(await sessionCookie("REQUESTER"), "POST", { reason: "no" }), idParams(inv.id))).status).toBe(403);
    const admin = await sessionCookie("ADMIN");
    expect((await POST(apiRequest(admin, "POST", { reason: "" }), idParams(inv.id))).status).toBe(400);
    expect((await POST(apiRequest(admin, "POST", "null"), idParams(inv.id))).status).toBe(400);
    const ok = await POST(apiRequest(admin, "POST", { reason: "wrong supplier" }), idParams(inv.id));
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ status: "REJECTED" });
    expect((await POST(apiRequest(admin, "POST", { reason: "again" }), idParams(inv.id))).status).toBe(409);
  });

  it("a REQUESTER cannot tell an unknown id from a known one on reject", async () => {
    const { inv } = await matchedInvoice();
    const rita = await sessionCookie("REQUESTER");
    const known = await POST(apiRequest(rita, "POST", { reason: "no" }), idParams(inv.id));
    const unknown = await POST(apiRequest(rita, "POST", { reason: "no" }), idParams(crypto.randomUUID()));
    expect(known.status).toBe(403);
    expect(unknown.status).toBe(403);
    expect((await unknown.json()).error).toEqual((await known.json()).error);
  });

  it("a malformed id answers 400 on reject and on approve", async () => {
    const admin = await sessionCookie("ADMIN");
    expect((await POST(apiRequest(admin, "POST", { reason: "x" }), idParams("not-a-uuid"))).status).toBe(400);
    expect((await approve(apiRequest(admin, "POST"), idParams("not-a-uuid"))).status).toBe(400);
  });
});
