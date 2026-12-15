import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import { db, pool } from "@/lib/db";
import { requisitionLines } from "@/lib/db/schema";
import { seedOrg, truncateAll } from "@/lib/testing/seed";
import { archiveCategory, createCategory } from "./master-data/categories";
import { createContract, getContract, listContracts, updateContract, activateContract, type ContractInput } from "./contracts";
import { awardRfq, createRfq, getRfq, listRfqs, parseRfqInput, recordQuote, sendRfq, updateRfq } from "./sourcing";
import { parseContractFilters, parseContractInput } from "./contracts-input";

let org: Awaited<ReturnType<typeof seedOrg>>;
beforeEach(async () => {
  await truncateAll();
  await db.execute(sql`ALTER SEQUENCE contract_number_seq RESTART`);
  org = await seedOrg();
});
afterAll(async () => {
  await pool.end();
});

const category = (name: string) =>
  createCategory({ name, code: null, parentId: null, ownerUserId: null }, org.finance.id);

const contractInput = (patch: Partial<ContractInput> = {}): ContractInput => ({
  supplierId: org.supplier.id,
  title: "Office cleaning",
  type: "SERVICE",
  startDate: "2026-01-01",
  endDate: "2026-12-31",
  noticePeriodDays: 30,
  autoRenew: false,
  renewalTermMonths: null,
  totalValueMinor: 1_200_000,
  currency: "EUR",
  ownerUserId: org.finance.id,
  costCenterId: org.cc.id,
  notes: null,
  categoryId: null,
  ...patch,
});

const rfqInput = (categoryId: string | null) => ({
  title: "Chairs",
  description: null,
  currency: "EUR",
  dueDate: null,
  costCenterId: org.cc.id,
  categoryId,
  lines: [
    { description: "Chair", quantity: 5, unit: null },
    { description: "Lamp", quantity: 2, unit: null },
  ],
  supplierIds: [org.supplier.id],
});

describe("contracts: category", () => {
  it("stores an active category on create and shows it on the view", async () => {
    const cat = await category("Facilities");
    const c = await createContract(contractInput({ categoryId: cat.id }), org.finance.id);
    expect(c.categoryId).toBe(cat.id);
    expect((await getContract(c.id)).categoryId).toBe(cat.id);
  });

  it("defaults to no category", async () => {
    const c = await createContract(contractInput({ categoryId: undefined }), org.finance.id);
    expect(c.categoryId).toBeNull();
  });

  it("rejects an archived or unknown category on create and update", async () => {
    const cat = await category("Old");
    await archiveCategory(cat.id, org.finance.id);
    await expect(createContract(contractInput({ categoryId: cat.id }), org.finance.id)).rejects.toMatchObject({ code: "VALIDATION" });
    await expect(
      createContract(contractInput({ categoryId: crypto.randomUUID() }), org.finance.id),
    ).rejects.toMatchObject({ code: "VALIDATION" });
    const c = await createContract(contractInput(), org.finance.id);
    await expect(updateContract(c.id, { categoryId: cat.id }, org.finance.id)).rejects.toMatchObject({ code: "VALIDATION" });
  });

  it("updates and clears the category, also while ACTIVE", async () => {
    const a = await category("A");
    const c = await createContract(contractInput(), org.finance.id);
    expect((await updateContract(c.id, { categoryId: a.id }, org.finance.id)).categoryId).toBe(a.id);
    await activateContract(c.id, org.finance.id);
    expect((await updateContract(c.id, { categoryId: null }, org.finance.id)).categoryId).toBeNull();
  });

  it("filters the list by category", async () => {
    const a = await category("A");
    const b = await category("B");
    await createContract(contractInput({ categoryId: a.id, title: "in A" }), org.finance.id);
    await createContract(contractInput({ categoryId: b.id, title: "in B" }), org.finance.id);
    await createContract(contractInput({ title: "none" }), org.finance.id);
    expect((await listContracts({ categoryId: a.id })).map((c) => c.title)).toEqual(["in A"]);
  });

  it("parses categoryId on input and filters", () => {
    const id = crypto.randomUUID();
    expect(parseContractInput({ categoryId: id }, true)).toEqual({ categoryId: id });
    expect(parseContractInput({ categoryId: null }, true)).toEqual({ categoryId: null });
    expect(() => parseContractInput({ categoryId: "nope" }, true)).toThrow();
    expect(parseContractFilters(new URLSearchParams({ categoryId: id })).categoryId).toBe(id);
    expect(() => parseContractFilters(new URLSearchParams({ categoryId: "nope" }))).toThrow();
  });
});

describe("rfqs: category", () => {
  it("stores the category on create and on DRAFT edit, and rejects an archived one", async () => {
    const a = await category("A");
    const b = await category("B");
    const rfq = await createRfq(rfqInput(a.id), org.requester.id);
    expect((await getRfq(rfq.id)).categoryId).toBe(a.id);
    await updateRfq(rfq.id, { categoryId: b.id }, org.requester.id);
    expect((await getRfq(rfq.id)).categoryId).toBe(b.id);
    await updateRfq(rfq.id, { categoryId: null }, org.requester.id);
    expect((await getRfq(rfq.id)).categoryId).toBeNull();
    await archiveCategory(a.id, org.finance.id);
    await expect(createRfq(rfqInput(a.id), org.requester.id)).rejects.toMatchObject({ code: "VALIDATION" });
    await expect(updateRfq(rfq.id, { categoryId: a.id }, org.requester.id)).rejects.toMatchObject({ code: "VALIDATION" });
  });

  it("parses categoryId, defaulting to null on create", () => {
    const base = { title: "T", lines: [{ description: "x", quantity: 1 }], supplierIds: [crypto.randomUUID()] };
    expect(parseRfqInput(base).categoryId).toBeNull();
    const id = crypto.randomUUID();
    expect(parseRfqInput({ ...base, categoryId: id }).categoryId).toBe(id);
    expect(() => parseRfqInput({ ...base, categoryId: "nope" })).toThrow();
  });

  it("lists RFQs by category with the category in the payload", async () => {
    const a = await category("A");
    const filed = await createRfq(rfqInput(a.id), org.requester.id);
    await createRfq(rfqInput(null), org.requester.id);
    const rows = await listRfqs({ categoryId: a.id, limit: 50, offset: 0 });
    expect(rows.map((r) => r.id)).toEqual([filed.id]);
    expect(rows[0].categoryId).toBe(a.id);
  });

  it("award gives every created requisition line the RFQ category", async () => {
    const a = await category("A");
    const rfq = await createRfq(rfqInput(a.id), org.requester.id);
    await sendRfq(rfq.id, org.manager.id, null);
    const detail = await getRfq(rfq.id);
    const q = await recordQuote(
      rfq.id,
      org.supplier.id,
      { validUntil: null, leadTimeDays: 7, notes: null, prices: detail.lines.map((l) => ({ rfqLineId: l.id, unitPriceMinor: 100 })) },
      org.manager.id,
    );
    const { requisitionId } = await awardRfq(rfq.id, q.quoteId, org.manager.id);
    const lines = await db.select().from(requisitionLines).where(eq(requisitionLines.requisitionId, requisitionId));
    expect(lines).toHaveLength(2);
    expect(lines.every((l) => l.categoryId === a.id)).toBe(true);
  });

  it("award leaves lines uncategorised when the RFQ has no category", async () => {
    const rfq = await createRfq(rfqInput(null), org.requester.id);
    await sendRfq(rfq.id, org.manager.id, null);
    const detail = await getRfq(rfq.id);
    const q = await recordQuote(
      rfq.id,
      org.supplier.id,
      { validUntil: null, leadTimeDays: 7, notes: null, prices: detail.lines.map((l) => ({ rfqLineId: l.id, unitPriceMinor: 100 })) },
      org.manager.id,
    );
    const { requisitionId } = await awardRfq(rfq.id, q.quoteId, org.manager.id);
    const lines = await db.select().from(requisitionLines).where(eq(requisitionLines.requisitionId, requisitionId));
    expect(lines.every((l) => l.categoryId === null)).toBe(true);
  });
});
