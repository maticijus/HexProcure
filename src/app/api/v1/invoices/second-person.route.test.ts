import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { db, pool } from "@/lib/db";
import { users } from "@/lib/db/schema";
import { SESSION_COOKIE } from "@/lib/auth";
import { truncateAll } from "@/lib/testing/seed";
import { seedReadFixture } from "@/lib/testing/read-fixture";
import { startSession } from "@/lib/services/sessions";
import { createInvoice, matchInvoiceById } from "@/lib/services/p2p";
import { POST } from "./[id]/approve/route";

beforeEach(truncateAll);
afterAll(() => pool.end());

const cookie = async (userId: string) => `${SESSION_COOKIE}=${await startSession(userId)}`;
const approve = async (id: string, userId: string) =>
  POST(
    new Request(`http://x/api/v1/invoices/${id}/approve`, { method: "POST", headers: { cookie: await cookie(userId), "content-type": "application/json" } }),
    { params: Promise.resolve({ id }) },
  );

describe("POST /invoices/:id/approve with the second person rule", () => {
  it("POST /invoices/:id/approve answers 403 to the person who entered it", async () => {
    const f = await seedReadFixture();
    const [other] = await db.insert(users).values({ name: "Fay", email: `fay-${crypto.randomUUID()}@hex.test`, role: "FINANCE" }).returning();
    const inv = await createInvoice(
      { supplierId: f.supplier.id, purchaseOrderId: f.po.id, number: "INV-2P", lines: [{ poLineId: f.line.id, quantity: 2, unitPriceMinor: 1000 }] },
      f.finance.id,
    );
    await matchInvoiceById(inv.id, f.finance.id);

    const refused = await approve(inv.id, f.finance.id);
    expect(refused.status).toBe(403);
    expect(JSON.stringify(await refused.json())).toContain("The person who entered an invoice cannot approve it");

    const ok = await approve(inv.id, other.id);
    expect(ok.status).toBe(200);
  });
});
