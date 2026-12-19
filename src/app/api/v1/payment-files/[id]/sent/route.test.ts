import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { db, pool } from "@/lib/db";
import { invoiceLines, invoices, supplierBankDetails, users } from "@/lib/db/schema";
import { apiRequest, bearerRequest, idParams, sessionCookie } from "@/lib/testing/api";
import { legacyToken } from "@/lib/testing/tokens";
import { seedOrg, truncateAll } from "@/lib/testing/seed";
import { testIban } from "@/lib/testing/iban";
import { createApiToken } from "@/lib/services/api-tokens";
import { addDaysIso } from "@/domain/dates";
import { todayIso } from "@/lib/timezone";
import { setPaymentFileStoreForTesting } from "@/lib/services/payment-files";
import type { FileStore } from "@/lib/storage/file-store";
import { POST as exportFile } from "../../route";
import { POST as cancel } from "../cancel/route";
import { POST as sent } from "./route";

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

async function liveFile(cookie: string) {
  const o = await seedOrg();
  const [admin] = await db.insert(users).values({ name: "Ada", email: `ada-${crypto.randomUUID()}@hex.test`, role: "ADMIN" }).returning();
  await db.insert(supplierBankDetails).values({ supplierId: o.supplier.id, iban: testIban("DE", "000000000000000001"), changedByUserId: o.finance.id, confirmedByUserId: admin.id, confirmedAt: new Date() });
  const [inv] = await db.insert(invoices).values({ supplierId: o.supplier.id, currency: "EUR", number: "S-1", status: "APPROVED", statedTaxMinor: 0 }).returning();
  await db.insert(invoiceLines).values({ invoiceId: inv.id, quantity: 1, unitPriceMinor: 5_000 });
  const res = await exportFile(apiRequest(cookie, "POST", { invoiceIds: [inv.id], executionDate: addDaysIso(todayIso(), 2) }));
  expect(res.status).toBe(200);
  return (await res.json()).id as string;
}

describe("POST /payment-files/:id/sent", () => {
  it("FINANCE marks a live file as sent, a second mark and a cancel answer 409", async () => {
    const cookie = await sessionCookie("FINANCE");
    const id = await liveFile(cookie);
    expect((await sent(apiRequest(cookie, "POST", {}), idParams(id))).status).toBe(200);
    expect((await sent(apiRequest(cookie, "POST", {}), idParams(id))).status).toBe(409);
    expect((await cancel(apiRequest(cookie, "POST", {}), idParams(id))).status).toBe(409);
  });

  it("a REQUESTER or MANAGER session answers 403", async () => {
    const id = crypto.randomUUID();
    for (const role of ["REQUESTER", "MANAGER"] as const) {
      expect((await sent(apiRequest(await sessionCookie(role), "POST", {}), idParams(id))).status).toBe(403);
    }
  });

  it("every API token is refused, legacy:full included", async () => {
    const o = await seedOrg();
    const legacy = await legacyToken(o.finance.id);
    const scoped = await createApiToken({ name: "t", userId: o.finance.id, scopes: ["invoices:read"] });
    for (const plain of [legacy.plaintext, scoped.plaintext]) {
      expect((await sent(bearerRequest(plain, "POST", {}), idParams(crypto.randomUUID()))).status).toBe(403);
    }
  });

  it("an unknown file answers 404 and a bad id 400", async () => {
    const cookie = await sessionCookie("FINANCE");
    expect((await sent(apiRequest(cookie, "POST", {}), idParams(crypto.randomUUID()))).status).toBe(404);
    expect((await sent(apiRequest(cookie, "POST", {}), idParams("nope"))).status).toBe(400);
  });
});
