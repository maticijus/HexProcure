import { and, eq, isNotNull, lte, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import {
  orderTemplateLines,
  orderTemplates,
  requisitionLines,
  requisitions,
  costCenters,
  suppliers,
  users,
} from "@/lib/db/schema";
import { assertTotalWithinLimit, audit, DomainError } from "./p2p/shared";
import { addMonthsIso, cadenceStepMonths, type Cadence } from "./recurring-cadence";

export interface CreateOrderTemplateInput {
  name: string;
  requesterId: string;
  supplierId: string;
  costCenterId: string;
  cadence: Cadence;
  nextRunDate?: string;
  active?: boolean;
  lines: { description: string; quantity: number; unitPriceMinor: number; kind?: "GOODS" | "SERVICE"; categoryId?: string | null }[];
}

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export async function createOrderTemplate(input: CreateOrderTemplateInput) {
  if (!input.name?.trim()) throw new DomainError("VALIDATION", "name is required");
  const nextRunDate = input.nextRunDate ?? new Date().toISOString().slice(0, 10);
  if (!ISO_DATE_RE.test(nextRunDate)) {
    throw new DomainError("VALIDATION", "nextRunDate must be YYYY-MM-DD");
  }
  if (input.lines.length === 0) {
    throw new DomainError("VALIDATION", "at least one line is required");
  }
  assertTotalWithinLimit(input.lines);

  return db.transaction(async (tx) => {
    const [requester] = await tx.select().from(users).where(eq(users.id, input.requesterId));
    if (!requester) throw new DomainError("NOT_FOUND", "Requester not found");
    if (requester.deactivatedAt) throw new DomainError("INVALID_STATE", "Requester is deactivated");

    const [template] = await tx
      .insert(orderTemplates)
      .values({
        name: input.name.trim(),
        requesterId: input.requesterId,
        supplierId: input.supplierId,
        costCenterId: input.costCenterId,
        cadence: input.cadence,
        nextRunDate,
        ...(input.active === false ? { active: false } : {}),
      })
      .returning();

    await tx.insert(orderTemplateLines).values(
      input.lines.map((l) => ({
        templateId: template.id,
        description: l.description,
        quantity: l.quantity,
        unitPriceMinor: l.unitPriceMinor,
        kind: l.kind ?? "GOODS",
        categoryId: l.categoryId ?? null,
      })),
    );

    await audit(tx, "order_template", template.id, "CREATED", input.requesterId);

    return template;
  });
}

/** Advisory lock key; differs from TREE_LOCK (7_210_017) and DISPATCH_LOCK (7_210_018). */
const RECURRING_LOCK = 7_210_019;

export interface GenerationResult {
  created: number;
  /** Due templates left untouched because their supplier or cost center is archived, or their requester is deactivated. */
  skipped: { templateId: string; reason: string }[];
}

/** Generates DRAFT requisitions for all due active templates and advances their
 *  next_run_date by one cadence step. A transaction-scoped advisory lock taken
 *  before the due select serializes overlapping runs (timer, route, other
 *  nodes); the per-template row lock below only guards other writers. */
export async function generateDueRequisitions(
  today: string,
  actorUserId: string,
): Promise<GenerationResult> {
  return db.transaction(async (tx) => {
    // Waits for a running generation; the due select below then sees its advanced next_run_date.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(${RECURRING_LOCK})`);
    const due = await tx
      .select()
      .from(orderTemplates)
      .where(and(eq(orderTemplates.active, true), lte(orderTemplates.nextRunDate, today)));

    let created = 0;
    const skipped: GenerationResult["skipped"] = [];
    for (const template of due) {
      // serialize concurrent dispatchers per template
      await tx.execute(sql`SELECT id FROM order_templates WHERE id = ${template.id} FOR UPDATE`);

      const [archivedSupplier] = await tx
        .select({ id: suppliers.id })
        .from(suppliers)
        .where(and(eq(suppliers.id, template.supplierId), isNotNull(suppliers.archivedAt)));
      const [archivedCostCenter] = await tx
        .select({ id: costCenters.id })
        .from(costCenters)
        .where(and(eq(costCenters.id, template.costCenterId), isNotNull(costCenters.archivedAt)));
      if (archivedSupplier || archivedCostCenter) {
        const reason = `${archivedSupplier ? "supplier" : "cost center"} archived`;
        console.warn(
          `recurring: skipped template ${template.id} (${reason}) supplier=${template.supplierId} costCenter=${template.costCenterId}`,
        );
        skipped.push({ templateId: template.id, reason });
        continue;
      }

      // lock order: template row, then requester row
      const [requester] = await tx
        .select({ deactivatedAt: users.deactivatedAt })
        .from(users)
        .where(eq(users.id, template.requesterId))
        .for("share");
      if (requester?.deactivatedAt) {
        console.warn(`recurring: skipped template ${template.id} (requester deactivated) requester=${template.requesterId}`);
        skipped.push({ templateId: template.id, reason: "requester deactivated" });
        continue;
      }

      const lines = await tx
        .select()
        .from(orderTemplateLines)
        .where(eq(orderTemplateLines.templateId, template.id));
      if (lines.length === 0) continue;

      const [requisition] = await tx
        .insert(requisitions)
        .values({
          requesterId: template.requesterId,
          supplierId: template.supplierId,
          costCenterId: template.costCenterId,
          currency: "EUR",
        })
        .returning();

      await tx.insert(requisitionLines).values(
        lines.map((l) => ({
          requisitionId: requisition.id,
          description: l.description,
          quantity: l.quantity,
          unitPriceMinor: l.unitPriceMinor,
          kind: l.kind,
          categoryId: l.categoryId,
        })),
      );

      const nextDate = addMonthsIso(template.nextRunDate, cadenceStepMonths(template.cadence as Cadence));
      await tx
        .update(orderTemplates)
        .set({ nextRunDate: nextDate })
        .where(eq(orderTemplates.id, template.id));

      await audit(tx, "order_template", template.id, "ORDER_GENERATED", actorUserId, { requisitionId: requisition.id });
      created++;
    }
    return { created, skipped };
  });
}
