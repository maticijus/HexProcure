import { describe, it, expect, beforeEach, afterAll, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { db, pool } from "@/lib/db";
import { auditEvents, invoices, paymentFileItems, paymentFiles, suppliers, users } from "@/lib/db/schema";
import { seedOrg, truncateAll } from "@/lib/testing/seed";
import { apiRequest, bearerRequest, idParams, sessionCookie } from "@/lib/testing/api";
import { legacyToken } from "@/lib/testing/tokens";
import { testIban } from "@/lib/testing/iban";
import { createApiToken } from "@/lib/services/api-tokens";
import { runWithToken } from "@/lib/services/actor-context";
import { DomainError } from "@/lib/services/p2p";
import { errorToResponse } from "@/lib/api/helpers";
import {
  confirmBankDetails,
  getBankDetails,
  listBankDetailStatus,
  setBankDetails,
} from "@/lib/services/supplier-bank-details";
import { GET as getRoute, PUT as putRoute } from "@/app/api/v1/suppliers/[id]/bank-details/route";
import { POST as confirmRoute } from "@/app/api/v1/suppliers/[id]/bank-details/confirm/route";
import { GET as listSuppliersRoute } from "@/app/api/v1/suppliers/route";
import { GET as getSupplierRoute, PATCH as patchSupplierRoute } from "@/app/api/v1/suppliers/[id]/route";

const IBAN = testIban("DE", "000000000000000001");
const OTHER = testIban("DE", "000000000000000002");

beforeEach(async () => {
  vi.restoreAllMocks();
  await truncateAll();
});
afterAll(() => pool.end());

async function setup() {
  const s = await seedOrg();
  const [admin] = await db.insert(users).values({ name: "Ada", email: `ada-${crypto.randomUUID()}@hex.test`, role: "ADMIN" }).returning();
  const [admin2] = await db.insert(users).values({ name: "Bo", email: `bo-${crypto.randomUUID()}@hex.test`, role: "ADMIN" }).returning();
  return { ...s, admin, admin2 };
}

async function failsWith(p: Promise<unknown>, code: string, message?: string) {
  const err = await p.then(() => null, (e: unknown) => e);
  expect(err).toBeInstanceOf(DomainError);
  expect((err as DomainError).code).toBe(code);
  if (message) expect((err as DomainError).message).toBe(message);
}

describe("supplier bank details", () => {
  it("FINANCE sets bank details and they start unconfirmed", async () => {
    const s = await setup();
    const saved = await setBankDetails(s.supplier.id, { iban: IBAN }, s.finance.id);
    expect(saved).toMatchObject({ iban: IBAN, status: "UNCONFIRMED", changedByUserId: s.finance.id, confirmedByUserId: null, confirmedAt: null });
    expect(await getBankDetails(s.supplier.id, s.admin.id)).toMatchObject({ iban: IBAN, status: "UNCONFIRMED" });
    expect(await listBankDetailStatus()).toEqual([{ supplierId: s.supplier.id, status: "UNCONFIRMED" }]);
    await failsWith(getBankDetails(crypto.randomUUID(), s.admin.id), "NOT_FOUND");
  });

  it("a changed IBAN clears the confirmation", async () => {
    const s = await setup();
    await setBankDetails(s.supplier.id, { iban: IBAN }, s.finance.id);
    expect(await confirmBankDetails(s.supplier.id, { iban: IBAN }, s.admin.id)).toMatchObject({ status: "CONFIRMED", confirmedByUserId: s.admin.id });
    const changed = await setBankDetails(s.supplier.id, { iban: OTHER }, s.finance.id);
    expect(changed).toMatchObject({ iban: OTHER, status: "UNCONFIRMED", confirmedByUserId: null, confirmedAt: null });
  });

  it("the same IBAN again keeps the confirmation", async () => {
    const s = await setup();
    await setBankDetails(s.supplier.id, { iban: IBAN }, s.finance.id);
    await confirmBankDetails(s.supplier.id, { iban: IBAN }, s.admin.id);
    const again = await setBankDetails(s.supplier.id, { iban: IBAN.replace(/(.{4})/g, "$1 ").toLowerCase() }, s.finance.id);
    expect(again).toMatchObject({ iban: IBAN, status: "CONFIRMED", changedByUserId: s.finance.id });
    const events = await db.select().from(auditEvents).where(eq(auditEvents.action, "BANK_DETAILS_CHANGED"));
    expect(events).toHaveLength(1);
  });

  it("the person who changed bank details cannot confirm them", async () => {
    const s = await setup();
    await setBankDetails(s.supplier.id, { iban: IBAN }, s.admin.id);
    await failsWith(confirmBankDetails(s.supplier.id, { iban: IBAN }, s.admin.id), "FORBIDDEN", "Bank details must be confirmed by a second person");
    expect((await getBankDetails(s.supplier.id, s.admin.id)).status).toBe("UNCONFIRMED");
    expect(await confirmBankDetails(s.supplier.id, { iban: IBAN }, s.admin2.id)).toMatchObject({ status: "CONFIRMED" });
  });

  it("only an ADMIN confirms", async () => {
    const s = await setup();
    await setBankDetails(s.supplier.id, { iban: IBAN }, s.finance.id);
    for (const user of [s.finance, s.manager, s.requester]) {
      await failsWith(confirmBankDetails(s.supplier.id, { iban: IBAN }, user.id), "FORBIDDEN");
    }
    expect((await getBankDetails(s.supplier.id, s.admin.id)).status).toBe("UNCONFIRMED");
  });

  it("confirm refuses when the IBAN changed since it was read", async () => {
    const s = await setup();
    await setBankDetails(s.supplier.id, { iban: IBAN }, s.finance.id);
    await setBankDetails(s.supplier.id, { iban: OTHER }, s.finance.id);
    await failsWith(confirmBankDetails(s.supplier.id, { iban: IBAN }, s.admin.id), "INVALID_STATE", "Bank details changed; reload and check again");
    expect((await getBankDetails(s.supplier.id, s.admin.id)).status).toBe("UNCONFIRMED");
  });

  it("a REQUESTER or MANAGER session cannot read or write bank details", async () => {
    const s = await setup();
    await setBankDetails(s.supplier.id, { iban: IBAN }, s.finance.id);
    for (const user of [s.requester, s.manager]) {
      await failsWith(getBankDetails(s.supplier.id, user.id), "FORBIDDEN");
      await failsWith(setBankDetails(s.supplier.id, { iban: OTHER }, user.id), "FORBIDDEN");
    }
    for (const role of ["REQUESTER", "MANAGER"] as const) {
      const cookie = await sessionCookie(role);
      expect((await getRoute(apiRequest(cookie), idParams(s.supplier.id))).status).toBe(403);
      expect((await putRoute(apiRequest(cookie, "PUT", { iban: OTHER }), idParams(s.supplier.id))).status).toBe(403);
    }
    const finance = await sessionCookie("FINANCE");
    const res = await getRoute(apiRequest(finance), idParams(s.supplier.id));
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const put = await putRoute(apiRequest(finance, "PUT", { iban: OTHER }), idParams(s.supplier.id));
    expect(put.status).toBe(200);
    expect(put.headers.get("cache-control")).toBe("no-store");
  });

  it("every API token is refused, legacy:full and master-data:write included", async () => {
    const s = await setup();
    await setBankDetails(s.supplier.id, { iban: IBAN }, s.finance.id);
    const legacy = await legacyToken(s.admin.id);
    const scoped = await createApiToken({ name: "md", userId: s.admin.id, scopes: ["master-data:write", "suppliers:read"] });
    for (const plaintext of [legacy.plaintext, scoped.plaintext]) {
      expect((await getRoute(bearerRequest(plaintext, "GET", undefined, `http://x/api/v1/suppliers/${s.supplier.id}/bank-details`), idParams(s.supplier.id))).status).toBe(403);
      expect((await putRoute(bearerRequest(plaintext, "PUT", { iban: OTHER }, `http://x/api/v1/suppliers/${s.supplier.id}/bank-details`), idParams(s.supplier.id))).status).toBe(403);
      expect((await confirmRoute(bearerRequest(plaintext, "POST", { iban: IBAN }, `http://x/api/v1/suppliers/${s.supplier.id}/bank-details/confirm`), idParams(s.supplier.id))).status).toBe(403);
    }
    const token = { id: crypto.randomUUID(), kind: "user" as const, label: null };
    await runWithToken(token, async () => {
      await failsWith(getBankDetails(s.supplier.id, s.admin.id), "FORBIDDEN");
      await failsWith(setBankDetails(s.supplier.id, { iban: OTHER }, s.admin.id), "FORBIDDEN");
      await failsWith(confirmBankDetails(s.supplier.id, { iban: IBAN }, s.admin2.id), "FORBIDDEN");
    });
    expect((await getBankDetails(s.supplier.id, s.admin.id)).iban).toBe(IBAN);
    await runWithToken(token, () => failsWith(listBankDetailStatus(), "FORBIDDEN"));
  });

  it("a change is audited with old and new value masked to the last four characters", async () => {
    const s = await setup();
    await setBankDetails(s.supplier.id, { iban: IBAN }, s.finance.id);
    await setBankDetails(s.supplier.id, { iban: OTHER }, s.finance.id);
    await confirmBankDetails(s.supplier.id, { iban: OTHER }, s.admin.id);
    const events = await db.select().from(auditEvents).where(eq(auditEvents.entityId, s.supplier.id)).orderBy(auditEvents.createdAt);
    const by = (action: string) => events.filter((e) => e.action === action);
    expect(by("BANK_DETAILS_CHANGED").map((e) => e.payload)).toEqual([
      { oldIban: null, newIban: `****${IBAN.slice(-4)}` },
      { oldIban: `****${IBAN.slice(-4)}`, newIban: `****${OTHER.slice(-4)}` },
    ]);
    expect(by("BANK_DETAILS_CONFIRMED").map((e) => e.payload)).toEqual([{ iban: `****${OTHER.slice(-4)}` }]);
    expect(events.every((e) => e.entityType === "supplier")).toBe(true);
    expect(JSON.stringify(events)).not.toContain(IBAN);
    expect(JSON.stringify(events)).not.toContain(OTHER);
  });

  it("an invalid IBAN is refused and never echoed", async () => {
    const s = await setup();
    const bad = IBAN.slice(0, 2) + (IBAN.slice(2, 4) === "00" ? "01" : "00") + IBAN.slice(4);
    await failsWith(setBankDetails(s.supplier.id, { iban: bad }, s.finance.id), "VALIDATION", "IBAN is not valid");
    await failsWith(setBankDetails(s.supplier.id, { iban: 12 as unknown as string }, s.finance.id), "VALIDATION", "IBAN is not valid");
    const finance = await sessionCookie("FINANCE");
    const res = await putRoute(apiRequest(finance, "PUT", { iban: bad }), idParams(s.supplier.id));
    expect(res.status).toBe(400);
    expect(await res.text()).not.toContain(bad);
    expect(await db.select().from(auditEvents)).toHaveLength(0);
  });

  it("a failed write prints no IBAN", async () => {
    const s = await setup();
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const leaky = Object.assign(new Error(`Failed query: insert ... params: ${IBAN}`), { cause: { code: "23514", message: IBAN } });
    vi.spyOn(db, "transaction").mockRejectedValueOnce(leaky);
    const err = await setBankDetails(s.supplier.id, { iban: IBAN }, s.finance.id).then(() => null, (e: unknown) => e as Error);
    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(DomainError);
    expect(err!.message).toContain("23514");
    expect(JSON.stringify(err) + String(err!.stack) + String(err!.cause ?? "")).not.toContain(IBAN);
    const res = await errorToResponse(err);
    expect(await res.text()).not.toContain(IBAN);
    expect(JSON.stringify(log.mock.calls)).not.toContain(IBAN);
  });

  it("bank details of an archived supplier cannot change", async () => {
    const s = await setup();
    await setBankDetails(s.supplier.id, { iban: IBAN }, s.finance.id);
    await db.update(suppliers).set({ archivedAt: sql`now()` }).where(eq(suppliers.id, s.supplier.id));
    await failsWith(setBankDetails(s.supplier.id, { iban: OTHER }, s.finance.id), "INVALID_STATE");
    await failsWith(setBankDetails(crypto.randomUUID(), { iban: OTHER }, s.finance.id), "NOT_FOUND");
    expect((await getBankDetails(s.supplier.id, s.admin.id)).iban).toBe(IBAN);
  });

  it("confirm refuses an archived supplier", async () => {
    const s = await setup();
    await setBankDetails(s.supplier.id, { iban: IBAN }, s.finance.id);
    await db.update(suppliers).set({ archivedAt: sql`now()` }).where(eq(suppliers.id, s.supplier.id));
    await failsWith(confirmBankDetails(s.supplier.id, { iban: IBAN }, s.admin.id), "INVALID_STATE", "Supplier is archived");
    expect((await getBankDetails(s.supplier.id, s.admin.id)).status).toBe("UNCONFIRMED");
  });

  it("the confirm answer carries the status and no IBAN", async () => {
    const s = await setup();
    await setBankDetails(s.supplier.id, { iban: IBAN }, s.finance.id);
    const admin = await sessionCookie("ADMIN");
    const res = await confirmRoute(apiRequest(admin, "POST", { iban: IBAN }), idParams(s.supplier.id));
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toContain(IBAN);
    expect(JSON.parse(text)).toMatchObject({ status: "CONFIRMED" });
    expect(JSON.parse(text)).not.toHaveProperty("iban");
  });

  it("GET /suppliers and PATCH /suppliers/:id carry no bank details", async () => {
    const s = await setup();
    await setBankDetails(s.supplier.id, { iban: IBAN }, s.finance.id);
    const finance = await sessionCookie("FINANCE");
    const list = await listSuppliersRoute(apiRequest(finance));
    const one = await getSupplierRoute(apiRequest(finance), idParams(s.supplier.id));
    const patched = await patchSupplierRoute(apiRequest(finance, "PATCH", { name: "Acme GmbH 2", iban: OTHER }), idParams(s.supplier.id));
    for (const res of [list, one, patched]) {
      const text = await res.text();
      expect(text).not.toContain(IBAN);
      expect(text.toLowerCase()).not.toContain("iban");
    }
    expect((await getBankDetails(s.supplier.id, s.admin.id)).iban).toBe(IBAN);
  });

  it("a second live item for one invoice is refused by the database", async () => {
    const s = await setup();
    const [inv] = await db.insert(invoices).values({ supplierId: s.supplier.id, currency: "EUR", number: "BD-1" }).returning();
    const [file] = await db.insert(paymentFiles).values({
      id: crypto.randomUUID(), createdByUserId: s.finance.id, executionDate: "2026-12-30", currency: "EUR",
      totalMinor: 100, itemCount: 1, storageKey: "k", sha256: "x", sizeBytes: 1,
    }).returning();
    const item = { paymentFileId: file.id, invoiceId: inv.id, amountMinor: 100, ibanLast4: "0001" };
    await db.insert(paymentFileItems).values({ id: crypto.randomUUID(), ...item });
    await expect(db.insert(paymentFileItems).values({ id: crypto.randomUUID(), ...item })).rejects.toThrow();
    await db.update(paymentFileItems).set({ releasedAt: sql`now()` }).where(eq(paymentFileItems.paymentFileId, file.id));
    await db.insert(paymentFileItems).values({ id: crypto.randomUUID(), ...item });
  });
});
