import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db, pool } from "@/lib/db";
import { budgets, poLines } from "@/lib/db/schema";
import { seedOrg, truncateAll } from "@/lib/testing/seed";
import { buildPurchaseOrderPdf } from "./po-document";
import { approvedPoId, pdfText } from "./po-document.test-support";

// The font object lives as long as the process. This file has its own process, so its first test
// renders the first order. Keep the tests in this order.
describe("purchase order PDF after other orders", () => {
  let org: Awaited<ReturnType<typeof seedOrg>>;

  beforeAll(async () => {
    await truncateAll();
    org = await seedOrg();
    await db.update(budgets).set({ budgetedMinor: 10_000_000 });
  });

  async function orderWithItem(description: string) {
    const { poId } = await approvedPoId(org);
    await db.update(poLines).set({ description }).where(eq(poLines.purchaseOrderId, poId));
    return poId;
  }

  it("keeps the plain letter of an accented one that an earlier order printed", async () => {
    await buildPurchaseOrderPdf(await orderWithItem("\u017D\u00E1rovka"), true);

    const lines = pdfText(await buildPurchaseOrderPdf(await orderWithItem("Z\u00E1suvka"), true));

    expect(lines).toContain("Z\u00E1suvka");
  });

  it("keeps f and i as two letters", async () => {
    const lines = pdfText(await buildPurchaseOrderPdf(await orderWithItem("Profile filter, flange"), true));

    expect(lines).toContain("Profile filter, flange");
  });

  it("prints every letter of a text with the single characters U+FB01 and U+FB02", async () => {
    const lines = pdfText(await buildPurchaseOrderPdf(await orderWithItem("\uFB01lter \uFB02ange"), true));

    expect(lines).toContain("filter flange");
  });

  it("gives the same bytes before and after another order", async () => {
    const poId = await orderWithItem("Cable CEE-C13 AZ 20 kA");
    const before = await buildPurchaseOrderPdf(poId, true);
    await buildPurchaseOrderPdf(await orderWithItem("\u010Cesk\u00E1 \u0141\u00F3d\u017A \u0147u \u0160koda"), true);

    expect((await buildPurchaseOrderPdf(poId, true)).equals(before)).toBe(true);
  });
});

afterAll(async () => {
  await pool.end();
});
