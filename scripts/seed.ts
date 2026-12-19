import "dotenv/config";
import { hashPassword } from "../src/lib/auth";
import { db, pool } from "../src/lib/db";
import {
  users, suppliers, costCenters, budgets, approvalRules,
  requisitions, requisitionLines, approvals,
  purchaseOrders, poLines, invoices, invoiceLines,
  rfqs, rfqLines, rfqSuppliers, quotes, quoteLines,
} from "../src/lib/db/schema";
import { eq, sql } from "drizzle-orm";

async function main() {
  const existing = await db.select().from(users).where(eq(users.email, "admin@hexprocure.dev"));
  if (existing.length > 0) {
    console.log("Seed data already present - skipping");
    return;
  }

  const pw = hashPassword("password123");
  const ritaRows = await db.insert(users).values({ name: "Rita Requester", email: "rita@hexprocure.dev", passwordHash: pw }).returning();
  const [rita] = ritaRows;
  const maxRows = await db.insert(users).values({ name: "Max Manager", email: "max@hexprocure.dev", role: "MANAGER", passwordHash: pw }).returning();
  const [max] = maxRows;
  const [fiona] = await db.insert(users).values({ name: "Fiona Finance", email: "fiona@hexprocure.dev", role: "FINANCE", passwordHash: pw }).returning();
  await db.insert(users).values({ name: "Ada Admin", email: "admin@hexprocure.dev", role: "ADMIN", passwordHash: pw });

  const [acme] = await db.insert(suppliers).values({ name: "Acme Office GmbH", email: "orders@acme.de" }).returning();
  const [tech] = await db.insert(suppliers).values({ name: "TechSupply AG", email: "sales@techsupply.ch" }).returning();
  const [it] = await db.insert(costCenters).values({ name: "IT" }).returning();
  await db.insert(costCenters).values({ name: "Facilities" });
  const month = new Date().toISOString().slice(0, 7);
  await db.insert(budgets).values({ costCenterId: it.id, yearMonth: month, budgetedMinor: 5_000_000 });

  await db.insert(approvalRules).values([
    { sequence: 1, minMinor: 0, maxMinor: 50_000, approverRole: "MANAGER" },
    { sequence: 2, minMinor: 50_000, maxMinor: null, approverRole: "FINANCE" },
  ]);

  const [req1] = await db.insert(requisitions).values({
    requesterId: rita.id, supplierId: tech.id, costCenterId: it.id, status: "SUBMITTED",
  }).returning();
  await db.insert(requisitionLines).values({ requisitionId: req1.id, description: 'MacBook Pro 14"', quantity: 3, unitPriceMinor: 239_900 });
  await db.insert(approvals).values({ requisitionId: req1.id, approverRole: "FINANCE", sequence: 0 });

  const [req2] = await db.insert(requisitions).values({
    requesterId: rita.id, supplierId: acme.id, costCenterId: it.id, status: "APPROVED",
  }).returning();
  await db.insert(requisitionLines).values({ requisitionId: req2.id, description: "Standing desk", quantity: 4, unitPriceMinor: 44_900 });
  await db.insert(approvals).values({ requisitionId: req2.id, approverRole: "MANAGER", sequence: 0, decision: "APPROVE", decidedByUserId: max.id, decidedAt: new Date() });

  const [po] = await db.insert(purchaseOrders).values({
    requisitionId: req2.id, supplierId: acme.id, costCenterId: it.id,
  }).returning();
  await db.insert(poLines).values({ purchaseOrderId: po.id, description: "Standing desk", quantityOrdered: 4, unitPriceMinor: 44_900 });

  const [inv] = await db.insert(invoices).values({
    supplierId: acme.id, purchaseOrderId: po.id, currency: po.currency, number: "ACME-2026-001", createdByUserId: fiona.id,
  }).returning();
  await db.insert(invoiceLines).values({ invoiceId: inv.id, poLineId: (await db.select().from(poLines).where(eq(poLines.purchaseOrderId, po.id)))[0].id, quantity: 4, unitPriceMinor: 44_900 });

  const { rows: [{ n }] } = (await db.execute(sql`SELECT nextval('rfq_number_seq') AS n`)) as unknown as { rows: { n: string }[] };
  const [rfq] = await db.insert(rfqs).values({
    number: `RFQ-${String(n).padStart(4, "0")}`, title: "Team monitors", currency: "EUR", status: "SENT",
    createdBy: rita.id, costCenterId: it.id,
  }).returning();
  const [monitor] = await db.insert(rfqLines).values({ rfqId: rfq.id, position: 0, description: "27-inch monitor", quantity: 6, unit: "pcs" }).returning();
  await db.insert(rfqSuppliers).values([{ rfqId: rfq.id, supplierId: acme.id }, { rfqId: rfq.id, supplierId: tech.id }]);
  for (const [supplier, price] of [[acme, 31_900], [tech, 29_900]] as const) {
    const [quote] = await db.insert(quotes).values({ rfqId: rfq.id, supplierId: supplier.id, enteredBy: max.id, leadTimeDays: 5 }).returning();
    await db.insert(quoteLines).values({ quoteId: quote.id, rfqLineId: monitor.id, unitPriceMinor: price });
  }

  console.log("Seeded. Logins (password123):");
  console.log("  rita@hexprocure.dev / max@hexprocure.dev / fiona@hexprocure.dev / admin@hexprocure.dev");
}

main()
  .then(() => pool.end())
  .catch((e) => { console.error(e); pool.end(); process.exit(1); });
