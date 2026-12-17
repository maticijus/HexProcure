import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import { db, pool } from "@/lib/db";
import { approvals, integrationEvents, invoiceLines, invoices, users } from "@/lib/db/schema";
import { createRequisitionWithLine, seedOrg, truncateAll } from "@/lib/testing/seed";
import { createPurchaseOrder, decideApproval, matchInvoiceById, submitRequisition } from "@/lib/services/p2p";
import { activateContract, alertExpiringContracts, createContract } from "@/lib/services/contracts";
import { markRevoked, upsertQboConnection } from "@/lib/integrations/qbo-connection";

const events = (type: string) => db.select().from(integrationEvents).where(eq(integrationEvents.eventType, type));
const deactivate = (id: string) => db.update(users).set({ deactivatedAt: new Date() }).where(eq(users.id, id));

beforeEach(async () => {
  await truncateAll();
  await db.execute(sql`ALTER SEQUENCE contract_number_seq RESTART`);
});

afterAll(async () => {
  await pool.end();
});

describe("notification mail skips deactivated users", () => {
  it("approval requests go only to active users of the approver role", async () => {
    const s = await seedOrg();
    const [second] = await db.insert(users).values({ name: "M2", email: `m2-${crypto.randomUUID()}@hex.test`, role: "MANAGER" }).returning();
    await deactivate(s.manager.id);
    const req = await createRequisitionWithLine(s.requester.id, s.supplier.id, s.cc.id, 2, 1999);
    await submitRequisition(req.id, s.requester.id);
    const [event] = await events("APPROVAL_REQUESTED");
    expect(event.payload.to).toEqual([second.email]);
  });

  it("invoice exceptions go only to active FINANCE users", async () => {
    const s = await seedOrg();
    const req = await createRequisitionWithLine(s.requester.id, s.supplier.id, s.cc.id, 5, 2000);
    await submitRequisition(req.id, s.requester.id);
    const [approval] = await db.select().from(approvals);
    await decideApproval(approval.id, s.manager.id, "approve");
    const po = await createPurchaseOrder(req.id, s.manager.id);
    const [invoice] = await db.insert(invoices).values({ supplierId: s.supplier.id, purchaseOrderId: po.purchaseOrderId, currency: "EUR", number: "INV-D" }).returning();
    await db.insert(invoiceLines).values({ invoiceId: invoice.id, poLineId: null, quantity: 9, unitPriceMinor: 1 });
    await deactivate(s.finance.id);
    await matchInvoiceById(invoice.id, s.manager.id);
    expect(await events("INVOICE_EXCEPTION")).toHaveLength(0);
  });

  it("QBO connection problems skip deactivated FINANCE and ADMIN users", async () => {
    const s = await seedOrg();
    const [admin] = await db.insert(users).values({ name: "Ada", email: `ada-${crypto.randomUUID()}@hex.test`, role: "ADMIN" }).returning();
    await upsertQboConnection({ realmId: "r", accessToken: "a", refreshToken: "r", accessExpiresIn: 3600, userId: s.requester.id });
    await deactivate(s.finance.id);
    await markRevoked("Intuit rejected request: HTTP 401");
    const [event] = await events("INTEGRATION_ERROR");
    expect((event.payload as { to: string[] }).to).toEqual([admin.email]);
  });

  it("a contract expiry alert is not sent to a deactivated owner", async () => {
    const s = await seedOrg();
    const c = await createContract(
      {
        supplierId: s.supplier.id, title: "T", type: "SERVICE", startDate: "2026-01-01", endDate: "2026-07-20",
        noticePeriodDays: 10, autoRenew: false, renewalTermMonths: null, totalValueMinor: 1000, currency: "EUR",
        ownerUserId: s.finance.id, costCenterId: s.cc.id, notes: null,
      },
      s.finance.id,
    );
    await activateContract(c.id, s.finance.id);
    await deactivate(s.finance.id);
    expect(await alertExpiringContracts("2026-06-15", 60)).toBe(0);
    expect(await events("CONTRACT_EXPIRING")).toHaveLength(0);
  });
});
