import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { costCenters, rfqLines, rfqSuppliers, rfqs, suppliers } from "@/lib/db/schema";
import { canEditLines } from "@/domain/sourcing";
import { assertCategoriesPickable } from "@/lib/services/master-data/categories";
import { audit, DomainError, type Tx } from "@/lib/services/p2p/shared";
import type { RfqInput } from "./input";
import { assertBuyer, isBuyer, loadActor, lockRfq, moveRfq } from "./shared";

async function assertActiveSuppliers(tx: Tx, ids: string[]) {
  const rows = await tx
    .select({ id: suppliers.id })
    .from(suppliers)
    .where(and(inArray(suppliers.id, ids), isNull(suppliers.archivedAt)));
  if (rows.length !== ids.length) throw new DomainError("VALIDATION", "supplierIds must all be active suppliers");
}

async function assertActiveCostCenter(tx: Tx, id: string | null | undefined) {
  if (!id) return;
  const [cc] = await tx.select().from(costCenters).where(and(eq(costCenters.id, id), isNull(costCenters.archivedAt)));
  if (!cc) throw new DomainError("VALIDATION", "costCenterId must be an active cost center");
}

async function nextNumber(tx: Tx): Promise<string> {
  const { rows } = await tx.execute(sql`SELECT nextval('rfq_number_seq') AS n`);
  return `RFQ-${String((rows[0] as { n: string }).n).padStart(4, "0")}`;
}

async function writeLines(tx: Tx, rfqId: string, lines: RfqInput["lines"]) {
  await tx.delete(rfqLines).where(eq(rfqLines.rfqId, rfqId));
  await tx.insert(rfqLines).values(lines.map((l, position) => ({ rfqId, position, ...l })));
}

async function writeSuppliers(tx: Tx, rfqId: string, supplierIds: string[]) {
  await assertActiveSuppliers(tx, supplierIds);
  await tx.delete(rfqSuppliers).where(eq(rfqSuppliers.rfqId, rfqId));
  await tx.insert(rfqSuppliers).values(supplierIds.map((supplierId) => ({ rfqId, supplierId })));
}

export async function createRfq(input: RfqInput, actorUserId: string) {
  return db.transaction(async (tx) => {
    await loadActor(tx, actorUserId);
    await assertActiveCostCenter(tx, input.costCenterId);
    if (input.categoryId) await assertCategoriesPickable([input.categoryId]);
    const [rfq] = await tx
      .insert(rfqs)
      .values({
        number: await nextNumber(tx),
        title: input.title,
        description: input.description,
        currency: input.currency,
        dueDate: input.dueDate,
        costCenterId: input.costCenterId,
        categoryId: input.categoryId,
        createdBy: actorUserId,
      })
      .returning();
    await writeSuppliers(tx, rfq.id, input.supplierIds);
    await writeLines(tx, rfq.id, input.lines);
    await audit(tx, "rfq", rfq.id, "CREATED", actorUserId, {
      number: rfq.number,
      lineCount: input.lines.length,
      supplierCount: input.supplierIds.length,
    });
    return { id: rfq.id, number: rfq.number, status: rfq.status };
  });
}

export async function updateRfq(rfqId: string, patch: Partial<RfqInput>, actorUserId: string) {
  return db.transaction(async (tx) => {
    const actor = await loadActor(tx, actorUserId);
    const rfq = await lockRfq(tx, rfqId);
    if (rfq.createdBy !== actor.id && !isBuyer(actor.role)) {
      throw new DomainError("FORBIDDEN", "Only the creator or a buyer can edit this RFQ");
    }
    if (!canEditLines(rfq.status)) throw new DomainError("INVALID_STATE", `Cannot edit an RFQ in status ${rfq.status}`);
    await assertActiveCostCenter(tx, patch.costCenterId);
    if (patch.categoryId) await assertCategoriesPickable([patch.categoryId]);
    const { lines, supplierIds, ...fields } = patch;
    await tx.update(rfqs).set({ ...fields, updatedAt: new Date() }).where(eq(rfqs.id, rfqId));
    if (lines) await writeLines(tx, rfqId, lines);
    if (supplierIds) await writeSuppliers(tx, rfqId, supplierIds);
    await audit(tx, "rfq", rfqId, "UPDATED", actorUserId, { fields: Object.keys(patch) });
    return { id: rfqId, status: rfq.status };
  });
}

export async function closeRfq(rfqId: string, actorUserId: string) {
  return db.transaction(async (tx) => {
    await assertBuyer(tx, actorUserId);
    const rfq = await lockRfq(tx, rfqId);
    await moveRfq(tx, rfq, "CLOSED", "close");
    await audit(tx, "rfq", rfqId, "CLOSED", actorUserId);
    return { status: "CLOSED" as const };
  });
}

export async function cancelRfq(rfqId: string, actorUserId: string) {
  return db.transaction(async (tx) => {
    const actor = await loadActor(tx, actorUserId);
    const rfq = await lockRfq(tx, rfqId);
    const ownDraft = rfq.status === "DRAFT" && rfq.createdBy === actor.id;
    if (!ownDraft && !isBuyer(actor.role)) throw new DomainError("FORBIDDEN", "Requires MANAGER, FINANCE or ADMIN role");
    await moveRfq(tx, rfq, "CANCELLED", "cancel");
    await audit(tx, "rfq", rfqId, "CANCELLED", actorUserId);
    return { status: "CANCELLED" as const };
  });
}
