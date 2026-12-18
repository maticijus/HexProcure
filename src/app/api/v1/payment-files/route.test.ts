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
import { GET, POST } from "./route";
import { GET as getOne } from "./[id]/route";
import { GET as download } from "./[id]/download/route";
import { POST as cancel } from "./[id]/cancel/route";

const DATE = addDaysIso(todayIso(), 2);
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

async function invoiceReady() {
  const o = await seedOrg();
  const [admin] = await db.insert(users).values({ name: "Ada", email: `ada-${crypto.randomUUID()}@hex.test`, role: "ADMIN" }).returning();
  await db.insert(supplierBankDetails).values({ supplierId: o.supplier.id, iban: testIban("DE", "000000000000000001"), changedByUserId: o.finance.id, confirmedByUserId: admin.id, confirmedAt: new Date() });
  const [inv] = await db.insert(invoices).values({ supplierId: o.supplier.id, currency: "EUR", number: "R-1", status: "APPROVED", statedTaxMinor: 0 }).returning();
  await db.insert(invoiceLines).values({ invoiceId: inv.id, quantity: 1, unitPriceMinor: 5_000 });
  return inv;
}

describe("payment file routes", () => {
  it("FINANCE exports, lists, reads, downloads and cancels", async () => {
    const inv = await invoiceReady();
    const cookie = await sessionCookie("FINANCE");
    const created = await POST(apiRequest(cookie, "POST", { invoiceIds: [inv.id], executionDate: DATE }));
    expect(created.status).toBe(200);
    const { id } = await created.json();
    expect((await (await GET(apiRequest(cookie))).json())[0].id).toBe(id);
    expect((await getOne(apiRequest(cookie), idParams(id))).status).toBe(200);
    const dl = await download(apiRequest(cookie), idParams(id));
    expect(dl.status).toBe(200);
    expect(dl.headers.get("content-type")).toBe("application/xml");
    expect(dl.headers.get("content-disposition")).toBe(`attachment; filename="pain001-${DATE}-${id.slice(0, 8)}.xml"`);
    expect(dl.headers.get("x-content-type-options")).toBe("nosniff");
    expect(dl.headers.get("cache-control")).toBe("no-store");
    expect((await dl.text()).startsWith("<?xml")).toBe(true);
    expect((await cancel(apiRequest(cookie, "POST", {}), idParams(id))).status).toBe(200);
    expect((await download(apiRequest(cookie), idParams(id))).status).toBe(409);
  });

  it("a REQUESTER or MANAGER session cannot export, list, download or cancel", async () => {
    const id = crypto.randomUUID();
    for (const role of ["REQUESTER", "MANAGER"] as const) {
      const cookie = await sessionCookie(role);
      expect((await POST(apiRequest(cookie, "POST", { invoiceIds: [], executionDate: DATE }))).status).toBe(403);
      expect((await GET(apiRequest(cookie))).status).toBe(403);
      expect((await getOne(apiRequest(cookie), idParams(id))).status).toBe(403);
      expect((await download(apiRequest(cookie), idParams(id))).status).toBe(403);
      expect((await cancel(apiRequest(cookie, "POST", {}), idParams(id))).status).toBe(403);
    }
  });

  it("every API token is refused, legacy:full included", async () => {
    const o = await seedOrg();
    const id = crypto.randomUUID();
    const legacy = await legacyToken(o.finance.id);
    const scoped = await createApiToken({ name: "t", userId: o.finance.id, scopes: ["invoices:read"] });
    for (const plain of [legacy.plaintext, scoped.plaintext]) {
      expect((await GET(bearerRequest(plain))).status).toBe(403);
      expect((await POST(bearerRequest(plain, "POST", { invoiceIds: [], executionDate: DATE }))).status).toBe(403);
      expect((await download(bearerRequest(plain), idParams(id))).status).toBe(403);
    }
  });

  it("validation answers 400, an unknown file 404", async () => {
    const cookie = await sessionCookie("FINANCE");
    expect((await POST(apiRequest(cookie, "POST", { invoiceIds: [], executionDate: DATE }))).status).toBe(400);
    expect((await download(apiRequest(cookie), idParams(crypto.randomUUID()))).status).toBe(404);
    expect((await download(apiRequest(cookie), idParams("nope"))).status).toBe(400);
  });
});
