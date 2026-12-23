import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import { db, pool } from "@/lib/db";
import { auditEvents, invoices } from "@/lib/db/schema";
import { seedOrg, truncateAll } from "@/lib/testing/seed";

const { getActor } = vi.hoisted(() => ({ getActor: vi.fn() }));
vi.mock("@/lib/api/helpers", async (orig) => ({ ...(await orig<object>()), getActor }));
const { POST } = await import("./route");

beforeEach(truncateAll);
afterAll(() => pool.end());

describe("credit note create after 40P01", () => {
  it("runs the create once more: one note, one audit row", async () => {
    const s = await seedOrg();
    getActor.mockResolvedValue({ id: s.finance.id, role: "FINANCE", token: null });
    const [credited] = await db
      .insert(invoices)
      .values({ supplierId: s.supplier.id, currency: "EUR", number: "INV-1", status: "APPROVED" })
      .returning();
    await db.execute(sql`INSERT INTO invoice_lines (invoice_id, description, cost_center_id, quantity, unit_price_minor)
      VALUES (${credited.id}, 'Consulting', ${s.cc.id}, 1, 10000)`);
    const body = {
      kind: "CREDIT_NOTE",
      creditedInvoiceId: credited.id,
      supplierId: s.supplier.id,
      number: "CN-1",
      lines: [{ description: "Consulting", costCenterId: s.cc.id, quantity: 1, unitPriceMinor: 2000 }],
    };
    const real = db.transaction.bind(db);
    const spy = vi.spyOn(db, "transaction").mockImplementationOnce((run, config) =>
      real(async (tx) => {
        const result = await run(tx);
        await tx.execute(sql`DO $$ BEGIN RAISE EXCEPTION 'deadlock' USING ERRCODE = '40P01'; END $$`);
        return result;
      }, config),
    );
    try {
      const res = await POST(new Request("http://x", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }));
      expect(res.status).toBe(201);
      expect(spy).toHaveBeenCalledTimes(2);
    } finally {
      spy.mockRestore();
    }
    const notes = await db.select().from(invoices).where(and(eq(invoices.creditedInvoiceId, credited.id), eq(invoices.kind, "CREDIT_NOTE")));
    expect(notes).toHaveLength(1);
    expect(await db.select().from(auditEvents).where(eq(auditEvents.entityId, notes[0].id))).toHaveLength(1);
  });
});
