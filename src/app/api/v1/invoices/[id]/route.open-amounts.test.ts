import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db, pool } from "@/lib/db";
import { invoices } from "@/lib/db/schema";
import { truncateAll } from "@/lib/testing/seed";
import { seedReadFixture } from "@/lib/testing/read-fixture";
import { runWithToken } from "@/lib/services/actor-context";
import { recordInvoicePayment } from "@/lib/services/p2p";
import { todayIso } from "@/lib/timezone";
import { GET as detail } from "./route";

beforeEach(truncateAll);
afterAll(() => pool.end());

const ctx = (id: string) => ({ params: Promise.resolve({ id }) });

describe("GET /api/v1/invoices/:id open amounts", () => {
  it("GET /invoices/:id of a paid invoice has openMinor 0", async () => {
    const f = await seedReadFixture();
    await db.update(invoices).set({ status: "APPROVED", statedTaxMinor: 0 }).where(eq(invoices.id, f.invoice.id));
    const before = await (await detail(new Request("http://x", { headers: f.auth }), ctx(f.invoice.id))).json();
    expect(before.openMinor).toBe(3000);
    await runWithToken(null, () => recordInvoicePayment(f.invoice.id, todayIso(), f.finance.id));
    const res = await detail(new Request("http://x", { headers: f.auth }), ctx(f.invoice.id));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ paymentStatus: "PAID", openMinor: 0, openNetMinor: 0, openGrossMinor: 0 });
  });
});
