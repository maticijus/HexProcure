import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db, pool } from "@/lib/db";
import { invoiceLines, invoices, paymentFileItems, supplierBankDetails, users } from "@/lib/db/schema";
import { apiRequest, bearerRequest, sessionCookie } from "@/lib/testing/api";
import { legacyToken } from "@/lib/testing/tokens";
import { seedOrg, truncateAll } from "@/lib/testing/seed";
import { testIban } from "@/lib/testing/iban";
import { createApiToken } from "@/lib/services/api-tokens";
import { addDaysIso } from "@/domain/dates";
import { todayIso } from "@/lib/timezone";
import { setPaymentFileStoreForTesting } from "@/lib/services/payment-files";
import type { FileStore } from "@/lib/storage/file-store";
import { POST as exportFile } from "../../../../route";
import { POST as sent } from "../../../sent/route";
import { POST as release } from "./route";

const mem = new Map<string, Buffer>();
const store: FileStore = {
  put: async (b) => {
    const k = crypto.randomUUID();
    mem.set(k, b);
    return k;
  },
  get: async (k) => mem.get(k)!,
  delete: async (k) => void mem.delete(k),
};

beforeEach(async () => {
  await truncateAll();
  mem.clear();
  setPaymentFileStoreForTesting(store);
  process.env.PAYMENT_DEBTOR_NAME = "Hex Probe Buyer";
  process.env.PAYMENT_DEBTOR_IBAN = testIban("DE", "000000000000000002");
});
afterAll(() => pool.end());

let seq = 0;
async function liveFile(cookie: string) {
  const o = await seedOrg();
  const [admin] = await db.insert(users).values({ name: "Ada", email: `ada-${crypto.randomUUID()}@hex.test`, role: "ADMIN" }).returning();
  await db.insert(supplierBankDetails).values({ supplierId: o.supplier.id, iban: testIban("DE", "000000000000000001"), changedByUserId: o.finance.id, confirmedByUserId: admin.id, confirmedAt: new Date() });
  const [inv] = await db.insert(invoices).values({ supplierId: o.supplier.id, currency: "EUR", number: `RR-${++seq}`, status: "APPROVED", statedTaxMinor: 0 }).returning();
  await db.insert(invoiceLines).values({ invoiceId: inv.id, quantity: 1, unitPriceMinor: 5_000 });
  const res = await exportFile(apiRequest(cookie, "POST", { invoiceIds: [inv.id], executionDate: addDaysIso(todayIso(), 2) }));
  const id = (await res.json()).id as string;
  const [item] = await db.select().from(paymentFileItems).where(eq(paymentFileItems.paymentFileId, id));
  return { id, itemId: item.id };
}
const params = (id: string, itemId: string) => ({ params: Promise.resolve({ id, itemId }) });
const call = (cookie: string, id: string, itemId: string, body: unknown) => release(apiRequest(cookie, "POST", body), params(id, itemId));

describe("POST /payment-files/:id/items/:itemId/release", () => {
  it("answers 409 before the mark, 400 for a bad reason, 200 once, 409 the second time", async () => {
    const cookie = await sessionCookie("FINANCE");
    const { id, itemId } = await liveFile(cookie);
    expect((await call(cookie, id, itemId, { reason: "returned by the bank" })).status).toBe(409);
    expect((await sent(apiRequest(cookie, "POST", {}), { params: Promise.resolve({ id }) })).status).toBe(200);
    expect((await call(cookie, id, itemId, { reason: "" })).status).toBe(400);
    expect((await call(cookie, id, itemId, null)).status).toBe(400);
    const ok = await call(cookie, id, itemId, { reason: "returned by the bank" });
    expect(ok.status).toBe(200);
    expect((await call(cookie, id, itemId, { reason: "returned by the bank" })).status).toBe(409);
  });

  it("an item under the id of another file answers 404", async () => {
    const cookie = await sessionCookie("FINANCE");
    const a = await liveFile(cookie);
    const b = await liveFile(cookie);
    expect((await call(cookie, b.id, a.itemId, { reason: "returned by the bank" })).status).toBe(404);
  });

  it("a REQUESTER or MANAGER session answers 403", async () => {
    for (const role of ["REQUESTER", "MANAGER"] as const) {
      expect((await call(await sessionCookie(role), crypto.randomUUID(), crypto.randomUUID(), { reason: "x" })).status).toBe(403);
    }
  });

  it("every API token is refused, legacy:full included", async () => {
    const o = await seedOrg();
    const legacy = await legacyToken(o.finance.id);
    const scoped = await createApiToken({ name: "t", userId: o.finance.id, scopes: ["invoices:read"] });
    for (const plain of [legacy.plaintext, scoped.plaintext]) {
      expect((await release(bearerRequest(plain, "POST", { reason: "x" }), params(crypto.randomUUID(), crypto.randomUUID()))).status).toBe(403);
    }
  });

  it("a bad id answers 400", async () => {
    const cookie = await sessionCookie("FINANCE");
    expect((await call(cookie, "nope", crypto.randomUUID(), { reason: "x" })).status).toBe(400);
    expect((await call(cookie, crypto.randomUUID(), "nope", { reason: "x" })).status).toBe(400);
  });
});
