import { eq, sql } from "drizzle-orm";
import { addDaysIso } from "@/domain/dates";
import { hashPassword } from "@/lib/auth";
import { db } from "@/lib/db";
import {
  approvals, invoiceLines, invoices, poLines, purchaseOrders, requisitionLines, requisitions, users,
} from "@/lib/db/schema";
import { createApiToken } from "@/lib/services/api-tokens";
import { uploadAttachment } from "@/lib/services/attachments";
import { activateContract, createContract } from "@/lib/services/contracts";
import { createApprovalRule } from "@/lib/services/master-data/approval-rules";
import { createBudget } from "@/lib/services/master-data/budgets";
import { createCategory, setCategorySuppliers } from "@/lib/services/master-data/categories";
import { createCostCenter } from "@/lib/services/master-data/cost-centers";
import { createSupplier } from "@/lib/services/master-data/suppliers";
import { decideApproval, submitRequisition } from "@/lib/services/p2p/requisitions";
import { createInvoice, matchInvoiceById } from "@/lib/services/p2p/invoices";
import { createPurchaseOrder } from "@/lib/services/p2p/purchase-orders";
import { addReceipt } from "@/lib/services/p2p/receipts";
import { createRfq, recordQuote, sendRfq } from "@/lib/services/sourcing";
import { truncateAll } from "@/lib/testing/seed";
import { miniPdf } from "./mini-pdf";

/** Amounts are written in euros here and stored as integer cents. */
const eur = (n: number) => Math.round(n * 100);

interface Ctx {
  password: string;
  today: string;
  month: string;
}

const SUPPLIERS = [
  ["Acme Office GmbH", "orders@acme-office.example"],
  ["Harbor Rope Co", "sales@harbor-rope.example"],
  ["Northwind Marine Supply", "quotes@northwind-marine.example"],
  ["Blue Anchor Tools", "hello@blue-anchor.example"],
  ["Cedar Paper Ltd", "orders@cedar-paper.example"],
] as const;

type Who = Record<"rita" | "max" | "fiona" | "ada", string>;
type Ids = Record<string, string>;

async function seedUsers(password: string): Promise<Who> {
  const hash = hashPassword(password);
  const rows = await db
    .insert(users)
    .values([
      { name: "Rita Requester", email: "rita@hexprocure.dev", role: "REQUESTER", passwordHash: hash },
      { name: "Max Manager", email: "max@hexprocure.dev", role: "MANAGER", passwordHash: hash },
      { name: "Fiona Finance", email: "fiona@hexprocure.dev", role: "FINANCE", passwordHash: hash },
      { name: "Ada Admin", email: "admin@hexprocure.dev", role: "ADMIN", passwordHash: hash },
    ])
    .returning();
  const id = (email: string) => rows.find((r) => r.email === email)!.id;
  return { rita: id("rita@hexprocure.dev"), max: id("max@hexprocure.dev"), fiona: id("fiona@hexprocure.dev"), ada: id("admin@hexprocure.dev") };
}

async function seedMasterData(who: Who, ctx: Ctx) {
  const supplier: Ids = {};
  for (const [name, email] of SUPPLIERS) supplier[name] = (await createSupplier({ name, email }, who.ada)).id;
  const cc: Ids = {};
  for (const name of ["IT", "Operations", "Facilities"]) cc[name] = (await createCostCenter({ name }, who.ada)).id;
  for (let back = 0; back < 3; back++) {
    const yearMonth = addDaysIso(`${ctx.month}-15`, -30 * back).slice(0, 7);
    for (const name of Object.keys(cc)) {
      await createBudget({ costCenterId: cc[name], yearMonth, budgetedMinor: eur(50_000), currency: "EUR" }, who.ada);
    }
  }
  // Two bands: up to 5,000 EUR needs Max, above that Fiona.
  await createApprovalRule({ minMinor: 0, maxMinor: eur(5_000), approverRole: "MANAGER", currency: "EUR" }, who.ada);
  await createApprovalRule({ minMinor: eur(5_000), maxMinor: null, approverRole: "FINANCE", currency: "EUR" }, who.ada);
  return { supplier, cc };
}

const TREE: { name: string; owner: keyof Who; preferred: string[]; children: { name: string; owner: keyof Who; preferred: string[] }[] }[] = [
  { name: "Facilities", owner: "max", preferred: ["Harbor Rope Co"], children: [
    { name: "Rope and Rigging", owner: "max", preferred: ["Harbor Rope Co", "Northwind Marine Supply"] },
    { name: "Cleaning", owner: "rita", preferred: ["Cedar Paper Ltd"] },
  ] },
  { name: "Office", owner: "fiona", preferred: ["Acme Office GmbH"], children: [
    { name: "Paper", owner: "fiona", preferred: ["Cedar Paper Ltd"] },
    { name: "Furniture", owner: "rita", preferred: ["Acme Office GmbH"] },
  ] },
  { name: "IT", owner: "ada", preferred: ["Blue Anchor Tools"], children: [
    { name: "Hardware", owner: "ada", preferred: ["Blue Anchor Tools", "Acme Office GmbH"] },
    { name: "Software", owner: "ada", preferred: ["Northwind Marine Supply"] },
    { name: "Cloud", owner: "ada", preferred: ["Northwind Marine Supply", "Blue Anchor Tools", "Acme Office GmbH"] },
  ] },
];

async function seedCategories(who: Who, supplier: Ids): Promise<Ids> {
  const cat: Ids = {};
  const make = async (name: string, parentId: string | null, owner: keyof Who, preferred: string[]) => {
    const row = await createCategory({ name, code: null, parentId, ownerUserId: who[owner] }, who.ada);
    cat[name] = row.id;
    await setCategorySuppliers(row.id, preferred.map((p) => ({ supplierId: supplier[p], preferred: true })), who.ada);
  };
  for (const parent of TREE) {
    await make(parent.name, null, parent.owner, parent.preferred);
    for (const child of parent.children) await make(child.name, cat[parent.name], child.owner, child.preferred);
  }
  return cat;
}

interface Line { description: string; quantity: number; unit: number; category: string }

async function insertRequisition(who: Who, supplierId: string, costCenterId: string, lines: Line[], cat: Ids) {
  const [req] = await db.insert(requisitions).values({ requesterId: who.rita, supplierId, costCenterId }).returning();
  await db.insert(requisitionLines).values(
    lines.map((l) => ({ requisitionId: req.id, description: l.description, quantity: l.quantity, unitPriceMinor: eur(l.unit), categoryId: cat[l.category] })),
  );
  return req.id;
}

async function approvedRequisition(who: Who, supplierId: string, costCenterId: string, lines: Line[], cat: Ids) {
  const id = await insertRequisition(who, supplierId, costCenterId, lines, cat);
  await submitRequisition(id, who.rita);
  const [approval] = await db.select().from(approvals).where(eq(approvals.requisitionId, id));
  await decideApproval(approval.id, who.max, "approve");
  return id;
}

async function receivedOrder(who: Who, requisitionId: string) {
  const { purchaseOrderId } = await createPurchaseOrder(requisitionId, who.fiona);
  const lines = await db.select().from(poLines).where(eq(poLines.purchaseOrderId, purchaseOrderId));
  return { purchaseOrderId, lines };
}

async function seedCoreFlow(who: Who, ids: { supplier: Ids; cc: Ids }, cat: Ids) {
  const { supplier, cc } = ids;
  // 1. Approved, ready for Create purchase order (about 1,500 EUR, one approval by Max).
  await approvedRequisition(who, supplier["Acme Office GmbH"], cc["Facilities"], [
    { description: "Standing desk frame", quantity: 2, unit: 450, category: "Furniture" },
    { description: "Desk lamp", quantity: 12, unit: 50, category: "Furniture" },
  ], cat);

  // 2. PO placed, goods ordered, no receipt yet.
  const open = await approvedRequisition(who, supplier["Harbor Rope Co"], cc["Operations"], [
    { description: "Mooring line 20 m", quantity: 10, unit: 42, category: "Rope and Rigging" },
    { description: "Fender 40 cm", quantity: 4, unit: 65, category: "Rope and Rigging" },
  ], cat);
  await createPurchaseOrder(open, who.fiona);

  // 3. Received in full, invoice agrees: MATCHED.
  const clean = await approvedRequisition(who, supplier["Cedar Paper Ltd"], cc["Operations"], [
    { description: "A4 paper, box of 5 reams", quantity: 20, unit: 24.5, category: "Paper" },
    { description: "Printer toner", quantity: 4, unit: 79, category: "Paper" },
  ], cat);
  const cleanPo = await receivedOrder(who, clean);
  await addReceipt(cleanPo.purchaseOrderId, cleanPo.lines.map((l) => ({ poLineId: l.id, quantityReceived: l.quantityOrdered })), who.fiona);
  const cleanInvoice = await createInvoice({
    supplierId: supplier["Cedar Paper Ltd"], purchaseOrderId: cleanPo.purchaseOrderId, number: "CEDAR-2026-0412",
    lines: cleanPo.lines.map((l) => ({ poLineId: l.id, quantity: l.quantityOrdered, unitPriceMinor: l.unitPriceMinor })),
  }, who.fiona);
  await matchInvoiceById(cleanInvoice.id, who.fiona);

  // 4. Received, invoice bills a higher price on one line: EXCEPTION.
  const bad = await approvedRequisition(who, supplier["Blue Anchor Tools"], cc["IT"], [
    { description: "Cordless drill", quantity: 5, unit: 89, category: "Hardware" },
    { description: "Bit set", quantity: 10, unit: 12, category: "Hardware" },
  ], cat);
  const badPo = await receivedOrder(who, bad);
  await addReceipt(badPo.purchaseOrderId, badPo.lines.map((l) => ({ poLineId: l.id, quantityReceived: l.quantityOrdered })), who.fiona);
  const badInvoice = await createInvoice({
    supplierId: supplier["Blue Anchor Tools"], purchaseOrderId: badPo.purchaseOrderId, number: "BLUE-7731",
    lines: badPo.lines.map((l, i) => ({ poLineId: l.id, quantity: l.quantityOrdered, unitPriceMinor: i === 0 ? l.unitPriceMinor + eur(10) : l.unitPriceMinor })),
  }, who.fiona);
  await matchInvoiceById(badInvoice.id, who.fiona);
}

// One approved invoice per row and month. Hardware is clearly the largest category.
const HISTORY: { category: string; supplier: string; cc: string; item: string; unit: number; qty: [number, number, number] }[] = [
  { category: "Hardware", supplier: "Blue Anchor Tools", cc: "IT", item: "Laptop dock", unit: 180, qty: [30, 22, 26] },
  { category: "Cloud", supplier: "Northwind Marine Supply", cc: "IT", item: "Cloud hosting block", unit: 400, qty: [3, 3, 4] },
  { category: "Software", supplier: "Northwind Marine Supply", cc: "IT", item: "Licence seat", unit: 60, qty: [14, 14, 16] },
  { category: "Rope and Rigging", supplier: "Harbor Rope Co", cc: "Operations", item: "Dock line 30 m", unit: 55, qty: [12, 15, 9] },
  { category: "Paper", supplier: "Cedar Paper Ltd", cc: "Operations", item: "A4 paper, box", unit: 24, qty: [25, 20, 22] },
  { category: "Furniture", supplier: "Acme Office GmbH", cc: "Facilities", item: "Task chair", unit: 220, qty: [4, 6, 3] },
  { category: "Cleaning", supplier: "Cedar Paper Ltd", cc: "Facilities", item: "Cleaning supplies crate", unit: 38, qty: [8, 8, 8] },
];

const INVOICE_PREFIX: Record<string, string> = {
  "Acme Office GmbH": "ACME", "Harbor Rope Co": "HARBOR", "Northwind Marine Supply": "NWM", "Blue Anchor Tools": "BLUE", "Cedar Paper Ltd": "CEDAR",
};
let historySeq = 0;
/** A number that reads like a supplier's own, unique across the seed. */
const historyInvoiceNumber = (supplier: string, when: Date) =>
  `${INVOICE_PREFIX[supplier]}-${when.getUTCFullYear()}-${String(600 + ++historySeq * 37).padStart(4, "0")}`;

async function seedHistory(who: Who, ids: { supplier: Ids; cc: Ids }, cat: Ids, ctx: Ctx) {
  historySeq = 0;
  for (let back = 1; back <= 2; back++) {
    // Mid-month, so a backdated row never lands in the wrong month near a boundary.
    const when = new Date(`${addDaysIso(`${ctx.month}-15`, -30 * back)}T10:00:00Z`);
    for (const row of HISTORY) {
      const qty = row.qty[back];
      const [po] = await db.insert(purchaseOrders).values({
        supplierId: ids.supplier[row.supplier], costCenterId: ids.cc[row.cc], status: "CLOSED", createdAt: when,
      }).returning();
      const [line] = await db.insert(poLines).values({
        purchaseOrderId: po.id, description: row.item, quantityOrdered: qty, unitPriceMinor: eur(row.unit), categoryId: cat[row.category],
      }).returning();
      const [inv] = await db.insert(invoices).values({
        supplierId: po.supplierId, purchaseOrderId: po.id, currency: po.currency, number: historyInvoiceNumber(row.supplier, when),
        status: "APPROVED", createdAt: when, createdByUserId: who.fiona, approvedByUserId: who.ada,
      }).returning();
      await db.insert(invoiceLines).values({ invoiceId: inv.id, poLineId: line.id, quantity: qty, unitPriceMinor: eur(row.unit) });
    }
  }
  // This month's approved spend, so the current month is not empty.
  const when = new Date();
  for (const row of HISTORY.slice(0, 5)) {
    const [po] = await db.insert(purchaseOrders).values({
      supplierId: ids.supplier[row.supplier], costCenterId: ids.cc[row.cc], status: "CLOSED", createdAt: when,
    }).returning();
    const [line] = await db.insert(poLines).values({
      purchaseOrderId: po.id, description: row.item, quantityOrdered: row.qty[0], unitPriceMinor: eur(row.unit), categoryId: cat[row.category],
    }).returning();
    const [inv] = await db.insert(invoices).values({
      supplierId: po.supplierId, purchaseOrderId: po.id, currency: po.currency, number: historyInvoiceNumber(row.supplier, when), status: "APPROVED", createdAt: when,
      createdByUserId: who.fiona, approvedByUserId: who.ada,
    }).returning();
    await db.insert(invoiceLines).values({ invoiceId: inv.id, poLineId: line.id, quantity: row.qty[0], unitPriceMinor: eur(row.unit) });
  }
}

async function seedSourcing(who: Who, ids: { supplier: Ids; cc: Ids }, cat: Ids, ctx: Ctx) {
  const invited = ["Harbor Rope Co", "Northwind Marine Supply", "Blue Anchor Tools"].map((n) => ids.supplier[n]);
  const lines = [
    { description: "Mooring line 20 m", quantity: 10, unit: "pcs" },
    { description: "Fender 40 cm", quantity: 6, unit: "pcs" },
    { description: "Shackle set", quantity: 4, unit: "sets" },
  ];
  const rfq = await createRfq({
    title: "Dock hardware for the spring refit", description: "Delivery to the main yard before the end of next month.", currency: "EUR",
    dueDate: addDaysIso(ctx.today, 14), costCenterId: ids.cc["Operations"], categoryId: cat["Rope and Rigging"], lines, supplierIds: invited,
  }, who.ada);
  await sendRfq(rfq.id, who.ada, null);
  const rfqLines = await db.execute(sql`SELECT id FROM rfq_lines WHERE rfq_id = ${rfq.id} ORDER BY position`);
  const lineIds = (rfqLines.rows as { id: string }[]).map((r) => r.id);
  const quotes: [string, number[], string | null, number][] = [
    ["Harbor Rope Co", [42, 65, 18], addDaysIso(ctx.today, 21), 7],
    ["Northwind Marine Supply", [46, 69, 21], addDaysIso(ctx.today, 21), 5],
    // Cheapest, and past its valid-until date, so the award needs a person to confirm.
    ["Blue Anchor Tools", [39, 59, 16], addDaysIso(ctx.today, -5), 10],
  ];
  for (const [name, prices, validUntil, leadTimeDays] of quotes) {
    await recordQuote(rfq.id, ids.supplier[name], {
      validUntil, leadTimeDays, notes: null, prices: prices.map((p, i) => ({ rfqLineId: lineIds[i], unitPriceMinor: eur(p) })),
    }, who.ada);
  }
  // Left in DRAFT with the same three suppliers invited, for the create-and-send take.
  await createRfq({
    title: "Office chairs for the new desks", description: null, currency: "EUR", dueDate: null, costCenterId: ids.cc["Facilities"], categoryId: cat["Furniture"],
    lines: [{ description: "Task chair", quantity: 8, unit: "pcs" }], supplierIds: invited,
  }, who.ada);
}

async function seedContracts(who: Who, ids: { supplier: Ids; cc: Ids }, cat: Ids, ctx: Ctx) {
  const day = (offset: number) => addDaysIso(ctx.today, offset);
  const base = { autoRenew: false, renewalTermMonths: null, currency: "EUR", notes: null };
  const specs = [
    { supplier: "Acme Office GmbH", title: "Office furniture framework", category: "Furniture", cc: "Facilities", type: "SUPPLY" as const, start: -300, end: 430, notice: 30, value: eur(60_000), owner: who.ada },
    { supplier: "Northwind Marine Supply", title: "Cloud hosting agreement", category: "Cloud", cc: "IT", type: "SERVICE" as const, start: -200, end: 520, notice: 60, value: eur(28_800), owner: who.max },
    { supplier: "Cedar Paper Ltd", title: "Paper and toner supply", category: "Paper", cc: "Operations", type: "SUPPLY" as const, start: -120, end: 700, notice: 30, value: eur(12_000), owner: who.ada },
    // Warned: the notice deadline (day 45) is inside the 60-day warning period, the renewal date (day 90) is after it.
    { supplier: "Harbor Rope Co", title: "Rope and rigging supply", category: "Rope and Rigging", cc: "Operations", type: "SUPPLY" as const, start: -275, end: 90, notice: 45, value: eur(36_000), owner: who.ada, autoRenew: true, renewalTermMonths: 12 },
    // Already past its notice deadline (10 days ago), still running.
    { supplier: "Blue Anchor Tools", title: "Tool servicing", category: "Hardware", cc: "IT", type: "SERVICE" as const, start: -340, end: 20, notice: 30, value: eur(9_600), owner: who.ada },
  ];
  const created: Record<string, string> = {};
  for (const s of specs) {
    const view = await createContract({
      ...base, supplierId: ids.supplier[s.supplier], title: s.title, type: s.type, startDate: day(s.start), endDate: day(s.end),
      noticePeriodDays: s.notice, totalValueMinor: s.value, ownerUserId: s.owner,
      categoryId: cat[s.category], costCenterId: ids.cc[s.cc],
      ...(s.autoRenew ? { autoRenew: true, renewalTermMonths: s.renewalTermMonths } : {}),
    }, who.ada);
    await activateContract(view.id, who.ada);
    created[s.title] = view.id;
  }
  const warned = created["Rope and rigging supply"];
  const docs: [string, string, string[]][] = [
    ["signed-contract.pdf", "Rope and rigging supply: signed copy", ["Fictional demo document.", "Harbor Rope Co and the buyer agree the supply of rope and rigging.", "Signed by both parties."]],
    ["terms-and-conditions.pdf", "Rope and rigging supply: terms", ["Fictional demo document.", "Payment within 30 days of invoice.", "Notice of 45 days before the end date."]],
  ];
  for (const [filename, title, text] of docs) {
    await uploadAttachment({ content: miniPdf(title, text), filename, mimeType: "application/pdf", entityType: "contract", entityId: warned, actorUserId: who.ada });
  }
}

export interface DemoSeedResult {
  /** Plaintext agent token. Returned once; the caller prints it and never stores it. */
  agentToken: string;
}

/** Wipes the database and builds the demo dataset through the service layer.
 *  Callers must have passed assertDemoDatabase first. */
export async function runDemoSeed(opts: { password: string }): Promise<DemoSeedResult> {
  const today = new Date().toISOString().slice(0, 10);
  const ctx: Ctx = { password: opts.password, today, month: today.slice(0, 7) };
  await truncateAll();
  // Human numbers start again at 0001 on every run, so the videos can name RFQ-0001 and CTR-0004.
  await db.execute(sql`ALTER SEQUENCE rfq_number_seq RESTART`);
  await db.execute(sql`ALTER SEQUENCE contract_number_seq RESTART`);
  const who = await seedUsers(ctx.password);
  const ids = await seedMasterData(who, ctx);
  const cat = await seedCategories(who, ids.supplier);
  await seedHistory(who, ids, cat, ctx);
  await seedCoreFlow(who, ids, cat);
  await seedSourcing(who, ids, cat, ctx);
  await seedContracts(who, ids, cat, ctx);
  const token = await createApiToken({
    name: "Procurement agent", userId: who.ada, createdBy: who.ada, kind: "agent", agentLabel: "Procurement agent",
    scopes: [
      "requisitions:read", "requisitions:write", "purchase-orders:read", "purchase-orders:write",
      "sourcing:read", "sourcing:write", "sourcing:send", "contracts:read", "categories:read",
    ],
    autoApprove: { limitMinor: eur(500), dailyLimitMinor: eur(1_000), currency: "EUR" },
  });
  return { agentToken: token.plaintext };
}
