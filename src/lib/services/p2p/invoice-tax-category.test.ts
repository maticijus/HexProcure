import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db, pool } from "@/lib/db";
import { invoiceLines } from "@/lib/db/schema";
import { seedReadFixture } from "@/lib/testing/read-fixture";
import { truncateAll } from "@/lib/testing/seed";
import { createInvoice } from "@/lib/services/p2p";
import { getInvoice } from "@/lib/services/reads";

beforeEach(truncateAll);
afterAll(() => pool.end());

async function create(number: string, line: Record<string, unknown>) {
  const f = await seedReadFixture();
  const input = {
    supplierId: f.supplier.id,
    purchaseOrderId: f.po.id,
    number,
    lines: [{ poLineId: f.line.id, quantity: 2, unitPriceMinor: 1000, taxRateBps: 1900, ...line }],
  };
  return { f, make: () => createInvoice(input as Parameters<typeof createInvoice>[0], f.finance.id) };
}

describe("createInvoice with a tax category", () => {
  it("stores the code on the line and getInvoice reads it back", async () => {
    const { make } = await create("INV-AE", { taxCategory: "AE", taxRateBps: null });
    const invoice = await make();
    const [row] = await db.select().from(invoiceLines).where(eq(invoiceLines.invoiceId, invoice.id));
    expect(row.taxCategory).toBe("AE");
    expect((await getInvoice(invoice.id)).lines.map((l) => l.taxCategory)).toEqual(["AE"]);
  });

  it.each(["S", "Z", "E", "AE", "K", "G", "O", "L", "M", "B"])("accepts the code %s", async (code) => {
    const { make } = await create(`INV-${code}`, { taxCategory: code });
    expect((await getInvoice((await make()).id)).lines[0].taxCategory).toBe(code);
  });

  it("stores null for a null or an absent field and the read says null", async () => {
    for (const [i, extra] of [{ taxCategory: null }, {}].entries()) {
      const { make } = await create(`INV-N${i}`, extra);
      expect((await getInvoice((await make()).id)).lines[0].taxCategory).toBeNull();
      await truncateAll();
    }
  });

  it.each(["X", "s", "", "AE ", "S;DROP", 5, {}, [], true])("refuses the value %j with VALIDATION", async (bad) => {
    const { make } = await create("INV-BAD", { taxCategory: bad });
    await expect(make()).rejects.toMatchObject({ code: "VALIDATION" });
  });
});
