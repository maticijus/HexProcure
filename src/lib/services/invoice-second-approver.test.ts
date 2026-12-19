import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { eq } from "drizzle-orm";
import { db, pool } from "@/lib/db";
import { auditEvents, invoices, users } from "@/lib/db/schema";
import { seedOrg, truncateAll } from "@/lib/testing/seed";
import { approveInvoice, createInvoice } from "@/lib/services/p2p";

beforeEach(truncateAll);
afterAll(() => pool.end());

type Org = Awaited<ReturnType<typeof seedOrg>>;

const noOrder = (s: Org, unitPriceMinor: number, number = "NP-1") => ({
  supplierId: s.supplier.id,
  number,
  currency: "EUR",
  issueDate: `${s.yearMonth}-15`,
  lines: [{ description: "Consulting", quantity: 1, unitPriceMinor, costCenterId: s.cc.id }],
});

const user = async (role: "MANAGER" | "FINANCE" | "ADMIN", name = role) => {
  const [row] = await db.insert(users).values({ name, email: `${name}-${crypto.randomUUID()}@hex.test`, role }).returning();
  return row;
};

/** 10 000 needs one MANAGER step, 50 000 a MANAGER step then a FINANCE step. */
const ONE_STEP = 10_000;
const TWO_STEPS = 50_000;
/** 80 000 needs one FINANCE step. */
const FINANCE_STEP = 80_000;

describe("second approver on an invoice without a purchase order", () => {
  it("the person who entered an invoice cannot approve it", async () => {
    const s = await seedOrg();
    const other = await user("FINANCE");
    const inv = await createInvoice(noOrder(s, FINANCE_STEP), s.finance.id);
    await expect(approveInvoice(inv.id, s.finance.id)).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: "The person who entered an invoice cannot approve it",
    });
    expect(await approveInvoice(inv.id, other.id)).toEqual({ status: "APPROVED" });
  });

  it("an ADMIN who entered an invoice cannot approve it", async () => {
    const s = await seedOrg();
    const ada = await user("ADMIN");
    await user("ADMIN");
    const inv = await createInvoice(noOrder(s, ONE_STEP), ada.id);
    await expect(approveInvoice(inv.id, ada.id)).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: "The person who entered an invoice cannot approve it",
    });
    const [row] = await db.select().from(invoices).where(eq(invoices.id, inv.id));
    expect(row.status).toBe("MATCHED");
  });

  it("one person cannot decide two steps of one invoice", async () => {
    const s = await seedOrg();
    const ada = await user("ADMIN");
    await user("ADMIN");
    const inv = await createInvoice(noOrder(s, TWO_STEPS), s.finance.id);
    expect(await approveInvoice(inv.id, ada.id)).toMatchObject({ status: "MATCHED", pendingSteps: 1 });
    await expect(approveInvoice(inv.id, ada.id)).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: "One person cannot decide two steps of one invoice",
    });
    expect(await approveInvoice(inv.id, (await user("ADMIN")).id)).toEqual({ status: "APPROVED" });
  });

  it("a second person with the role approves", async () => {
    const s = await seedOrg();
    const inv = await createInvoice(noOrder(s, TWO_STEPS), s.finance.id);
    expect(await approveInvoice(inv.id, s.manager.id)).toMatchObject({ status: "MATCHED", pendingSteps: 1 });
    const secondFinance = await user("FINANCE");
    expect(await approveInvoice(inv.id, secondFinance.id)).toEqual({ status: "APPROVED" });
  });

  it("the refusal names the missing role when no other active user can approve", async () => {
    const s = await seedOrg();
    const inv = await createInvoice(noOrder(s, FINANCE_STEP), s.finance.id);
    await expect(approveInvoice(inv.id, s.finance.id)).rejects.toMatchObject({
      code: "FORBIDDEN",
      message:
        "The person who entered an invoice cannot approve it. No other active user holds the role FINANCE or ADMIN: add one to approve this invoice",
    });
  });

  it("the refusal does not name a missing role while another active user can approve", async () => {
    const s = await seedOrg();
    await user("FINANCE");
    const inv = await createInvoice(noOrder(s, FINANCE_STEP), s.finance.id);
    await expect(approveInvoice(inv.id, s.finance.id)).rejects.toMatchObject({
      message: "The person who entered an invoice cannot approve it",
    });
  });

  it("a deactivated user does not count as an eligible approver", async () => {
    const s = await seedOrg();
    const gone = await user("ADMIN");
    await db.update(users).set({ deactivatedAt: new Date() }).where(eq(users.id, gone.id));
    const inv = await createInvoice(noOrder(s, FINANCE_STEP), s.finance.id);
    await expect(approveInvoice(inv.id, s.finance.id)).rejects.toMatchObject({
      message: expect.stringContaining("No other active user holds the role FINANCE or ADMIN"),
    });
  });

  it("only the current step is looked at, not later steps", async () => {
    const s = await seedOrg();
    const ada = await user("ADMIN");
    const inv = await createInvoice(noOrder(s, TWO_STEPS), ada.id);
    await user("MANAGER");
    // The refusal is about step one only: a MANAGER is free, so no missing role is named.
    await expect(approveInvoice(inv.id, ada.id)).rejects.toMatchObject({
      message: "The person who entered an invoice cannot approve it",
    });
  });

  it("an invoice with no recorded creator can be approved and the audit says so", async () => {
    const s = await seedOrg();
    const inv = await createInvoice(noOrder(s, ONE_STEP), s.finance.id);
    await db.update(invoices).set({ createdByUserId: null }).where(eq(invoices.id, inv.id));
    expect(await approveInvoice(inv.id, s.manager.id)).toEqual({ status: "APPROVED" });
    const rows = await db.select().from(auditEvents).where(eq(auditEvents.entityId, inv.id));
    const approvals = rows.filter((r) => r.action === "APPROVAL_STEP_APPROVED" || r.action === "APPROVED");
    expect(approvals).toHaveLength(2);
    for (const row of approvals) expect(row.payload).toMatchObject({ enteredByUnknown: true });
  });

  it("an invoice with a recorded creator carries no enteredByUnknown flag", async () => {
    const s = await seedOrg();
    const other = await user("MANAGER");
    const inv = await createInvoice(noOrder(s, ONE_STEP), s.finance.id);
    await approveInvoice(inv.id, other.id);
    const rows = await db.select().from(auditEvents).where(eq(auditEvents.entityId, inv.id));
    for (const row of rows.filter((r) => r.action === "APPROVAL_STEP_APPROVED")) {
      expect(row.payload).not.toHaveProperty("enteredByUnknown");
    }
  });
});
