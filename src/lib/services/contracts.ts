import { and, eq, getTableColumns, inArray, isNull, sql, type SQL } from "drizzle-orm";
import {
  DEFAULT_ALERT_DAYS,
  MAX_ALERT_DAYS,
  allowedTransitions,
  analyzeContract,
  canDelete,
  validateTerms,
  type ContractTimeline,
  type EffectiveStatus,
} from "@/domain/contracts";
import { isValidIsoDate } from "@/domain/dates";
import { db } from "@/lib/db";
import { categories, contracts, costCenters, integrationEvents, suppliers, users } from "@/lib/db/schema";
import { todayIso } from "@/lib/timezone";
import { audit, DomainError, type DbOrTx } from "@/lib/services/p2p/shared";
import { assertCategoriesPickable } from "./master-data/categories";
import { purgeStoredFiles, removeEntityAttachments } from "./attachments";
import { effectiveContracts } from "./contracts-query";
import type { ContractInput } from "./contracts-input";
import { DEFAULT_LIMIT } from "./reads";

export type { ContractInput };
export type ContractRow = typeof contracts.$inferSelect;
export type ContractView = ContractRow & ContractTimeline & { supplierName: string; ownerName: string; categoryName: string | null };

export interface ContractFilters {
  status?: EffectiveStatus;
  supplierId?: string;
  ownerId?: string;
  categoryId?: string;
  expiringWithinDays?: number;
  limit?: number;
  offset?: number;
}

const ACTIVE_EDITABLE = new Set(["notes", "ownerUserId", "categoryId"]);
const ALERT_BATCH = 500;
let warnedAlertDays = false;

export function contractAlertDays(): number {
  const raw = process.env.CONTRACT_ALERT_DAYS?.trim();
  if (!raw) return DEFAULT_ALERT_DAYS;
  const value = Number(raw);
  if (/^\d+$/.test(raw) && value >= 1 && value <= MAX_ALERT_DAYS) return value;
  if (!warnedAlertDays) {
    warnedAlertDays = true;
    console.warn(`CONTRACT_ALERT_DAYS "${raw}" is not a whole number from 1 to ${MAX_ALERT_DAYS}; using ${DEFAULT_ALERT_DAYS}`);
  }
  return DEFAULT_ALERT_DAYS;
}

const viewColumns = { ...getTableColumns(contracts), supplierName: suppliers.name, ownerName: users.name, categoryName: categories.name };

function selectViews(where?: SQL) {
  return db
    .select(viewColumns)
    .from(contracts)
    .innerJoin(suppliers, eq(suppliers.id, contracts.supplierId))
    .innerJoin(users, eq(users.id, contracts.ownerUserId))
    .leftJoin(categories, eq(categories.id, contracts.categoryId))
    .where(where);
}

function withTimeline<T extends ContractRow>(row: T, today: string, alertDays = contractAlertDays()) {
  return { ...row, ...analyzeContract(row, today, alertDays) };
}

export async function getContract(id: string, today = todayIso()): Promise<ContractView> {
  const [row] = await selectViews(eq(contracts.id, id));
  if (!row) throw new DomainError("NOT_FOUND", "Contract not found");
  return withTimeline(row, today);
}

function filterSql(filters: ContractFilters, today: string): SQL {
  const parts = [
    filters.status ? sql`AND d.eff = ${filters.status}` : sql``,
    filters.supplierId ? sql`AND d.supplier_id = ${filters.supplierId}` : sql``,
    filters.ownerId ? sql`AND d.owner_user_id = ${filters.ownerId}` : sql``,
    filters.categoryId ? sql`AND d.category_id = ${filters.categoryId}` : sql``,
    filters.expiringWithinDays === undefined
      ? sql``
      : sql`AND d.eff IN ('ACTIVE', 'EXPIRING') AND d.deadline IS NOT NULL AND d.deadline <= ${today}::date + ${filters.expiringWithinDays}::int`,
  ];
  return sql.join(parts, sql` `);
}

export async function listContracts(
  filters: ContractFilters = {},
  today = todayIso(),
  alertDays = contractAlertDays(),
): Promise<ContractView[]> {
  const order = filters.expiringWithinDays === undefined ? sql`d.created_at DESC, d.number DESC` : sql`d.deadline ASC, d.number DESC`;
  const { rows } = await db.execute(sql`
    SELECT d.id FROM ${effectiveContracts(today, alertDays)} d
    WHERE true ${filterSql(filters, today)}
    ORDER BY ${order}
    LIMIT ${filters.limit ?? DEFAULT_LIMIT} OFFSET ${filters.offset ?? 0}`);
  const ids = rows.map((r) => String(r.id));
  if (ids.length === 0) return [];
  const views = await selectViews(inArray(contracts.id, ids));
  const byId = new Map(views.map((v) => [v.id, withTimeline(v, today, alertDays)]));
  return ids.map((id) => byId.get(id)!);
}

export function expiringContracts(days: number, today = todayIso(), page: { limit?: number; offset?: number } = {}) {
  return listContracts({ expiringWithinDays: days, ...page }, today);
}

function assertTerms(terms: Omit<ContractInput, "supplierId">) {
  const errors = validateTerms(terms);
  if (errors.length > 0) throw new DomainError("VALIDATION", errors.join("; "), { errors });
}

async function assertReferences(input: Partial<ContractInput>) {
  if (input.supplierId) {
    const [supplier] = await db.select().from(suppliers).where(eq(suppliers.id, input.supplierId));
    if (!supplier) throw new DomainError("NOT_FOUND", "Supplier not found");
    if (supplier.archivedAt) throw new DomainError("INVALID_STATE", "Archived suppliers cannot get new contracts");
  }
  if (input.ownerUserId) {
    const [owner] = await db.select().from(users).where(eq(users.id, input.ownerUserId));
    if (!owner) throw new DomainError("NOT_FOUND", "Owner not found");
  }
  if (input.costCenterId) {
    const [cc] = await db.select().from(costCenters).where(eq(costCenters.id, input.costCenterId));
    if (!cc) throw new DomainError("NOT_FOUND", "Cost center not found");
  }
  if (input.categoryId) await assertCategoriesPickable([input.categoryId]);
}

async function nextNumber(tx: DbOrTx): Promise<string> {
  const { rows } = await tx.execute(sql`SELECT nextval('contract_number_seq') AS n`);
  return `CTR-${String(rows[0].n).padStart(4, "0")}`;
}

export async function createContract(input: ContractInput, actorUserId: string): Promise<ContractView> {
  assertTerms(input);
  await assertReferences(input);
  const id = await db.transaction(async (tx) => {
    const [row] = await tx
      .insert(contracts)
      .values({ ...input, number: await nextNumber(tx), createdBy: actorUserId })
      .returning();
    await audit(tx, "contract", row.id, "CREATED", actorUserId, { number: row.number });
    return row.id;
  });
  return getContract(id);
}

async function lockRow(tx: DbOrTx, id: string): Promise<ContractRow> {
  const [row] = await tx.select().from(contracts).where(eq(contracts.id, id)).for("update");
  if (!row) throw new DomainError("NOT_FOUND", "Contract not found");
  return row;
}

function assertEditable(current: ContractRow, fields: string[]) {
  if (current.status === "TERMINATED") throw new DomainError("INVALID_STATE", "Terminated contracts cannot be edited");
  const blocked = current.status === "ACTIVE" ? fields.filter((f) => !ACTIVE_EDITABLE.has(f)) : [];
  if (blocked.length > 0) {
    throw new DomainError(
      "VALIDATION",
      `${blocked.join(", ")} cannot be changed while ACTIVE; only notes and owner can, and renew extends the end date`,
    );
  }
}

export async function updateContract(
  id: string,
  patch: Partial<ContractInput>,
  actorUserId: string,
): Promise<ContractView> {
  const fields = Object.keys(patch);
  await db.transaction(async (tx) => {
    const current = await lockRow(tx, id);
    assertEditable(current, fields);
    if (fields.length === 0) return;
    assertTerms({ ...current, ...patch });
    await assertReferences(patch);
    const ownerChanged = patch.ownerUserId !== undefined && patch.ownerUserId !== current.ownerUserId;
    await tx
      .update(contracts)
      .set({ ...patch, ...(ownerChanged ? { lastAlertedForDeadline: null } : {}), updatedAt: new Date() })
      .where(eq(contracts.id, id));
    await audit(tx, "contract", id, "UPDATED", actorUserId, { fields });
  });
  return getContract(id);
}

async function transition(
  id: string,
  to: "ACTIVE" | "TERMINATED",
  action: string,
  actorUserId: string,
  set: Partial<ContractRow> = {},
  payload?: Record<string, unknown>,
): Promise<ContractView> {
  await db.transaction(async (tx) => {
    const current = await lockRow(tx, id);
    if (!allowedTransitions(current.status).includes(to)) {
      throw new DomainError("INVALID_STATE", `A ${current.status} contract cannot become ${to}`);
    }
    await tx.update(contracts).set({ ...set, status: to, updatedAt: new Date() }).where(eq(contracts.id, id));
    await audit(tx, "contract", id, action, actorUserId, payload);
  });
  return getContract(id);
}

export const activateContract = (id: string, actorUserId: string) =>
  transition(id, "ACTIVE", "ACTIVATED", actorUserId);

export async function terminateContract(id: string, reason: string, actorUserId: string): Promise<ContractView> {
  const trimmed = reason?.trim();
  if (!trimmed) throw new DomainError("VALIDATION", "A termination reason is required");
  return transition(id, "TERMINATED", "TERMINATED", actorUserId, { terminatedAt: new Date(), terminationReason: trimmed }, {
    reason: trimmed,
  });
}

export async function renewContract(
  id: string,
  endDate: string,
  actorUserId: string,
  today = todayIso(),
): Promise<ContractView> {
  if (!isValidIsoDate(endDate)) throw new DomainError("VALIDATION", "endDate must be a date like 2026-01-31");
  await db.transaction(async (tx) => {
    const current = await lockRow(tx, id);
    if (current.status !== "ACTIVE") throw new DomainError("INVALID_STATE", "Only ACTIVE contracts can be renewed");
    if (!current.endDate) throw new DomainError("VALIDATION", "An open-ended contract has no end date to extend");
    const running = analyzeContract(current, today).currentEnd ?? current.endDate;
    if (endDate <= running || endDate < today) {
      throw new DomainError("VALIDATION", `endDate must be after ${running} and not in the past`);
    }
    await tx.update(contracts).set({ endDate, updatedAt: new Date() }).where(eq(contracts.id, id));
    await audit(tx, "contract", id, "RENEWED", actorUserId, { from: current.endDate, to: endDate });
  });
  return getContract(id, today);
}

/** Drafts go with their documents: rows in the same transaction, stored files after it commits. */
export async function deleteContract(id: string, actorUserId: string): Promise<void> {
  const keys = await db.transaction(async (tx) => {
    const current = await lockRow(tx, id);
    if (!canDelete(current.status)) throw new DomainError("INVALID_STATE", "Only DRAFT contracts can be deleted");
    const removed = await removeEntityAttachments(tx, "contract", id);
    await tx.delete(contracts).where(eq(contracts.id, id));
    await audit(tx, "contract", id, "DELETED", actorUserId, { number: current.number, attachments: removed.length });
    return removed;
  });
  await purgeStoredFiles(keys);
}

/** Queues one owner mail per contract and notice deadline; the stamp keeps repeat and parallel runs quiet.
 *  The SQL narrows to contracts that are EXPIRING and not yet stamped for their deadline, at most ALERT_BATCH per run. */
export async function alertExpiringContracts(today = todayIso(), alertDays = contractAlertDays()): Promise<number> {
  const { rows } = await db.execute(sql`
    SELECT d.id FROM ${effectiveContracts(today, alertDays)} d
    WHERE d.status = 'ACTIVE' AND d.eff = 'EXPIRING' AND d.last_alerted_for_deadline IS DISTINCT FROM d.deadline
    ORDER BY d.deadline ASC LIMIT ${ALERT_BATCH}`);
  const ids = rows.map((r) => String(r.id));
  if (ids.length === 0) return 0;
  const candidates = await db
    .select({ ...getTableColumns(contracts), supplierName: suppliers.name, ownerEmail: users.email })
    .from(contracts)
    .innerJoin(suppliers, eq(suppliers.id, contracts.supplierId))
    .innerJoin(users, eq(users.id, contracts.ownerUserId))
    .where(and(inArray(contracts.id, ids), isNull(users.deactivatedAt)));
  let queued = 0;
  for (const row of candidates) {
    const timeline = analyzeContract(row, today, alertDays);
    const deadline = timeline.noticeDeadline;
    if (timeline.effectiveStatus !== "EXPIRING" || !deadline || row.lastAlertedForDeadline === deadline) continue;
    if (await stampAndQueue(row, timeline, deadline, today)) queued += 1;
  }
  return queued;
}

async function stampAndQueue(
  row: ContractRow & { supplierName: string; ownerEmail: string },
  timeline: ContractTimeline,
  deadline: string,
  today: string,
): Promise<boolean> {
  return db.transaction(async (tx) => {
    const claimed = await tx
      .update(contracts)
      .set({ lastAlertedForDeadline: deadline })
      .where(
        and(
          eq(contracts.id, row.id),
          eq(contracts.ownerUserId, row.ownerUserId),
          sql`${contracts.lastAlertedForDeadline} IS DISTINCT FROM ${deadline}::date`,
        ),
      )
      .returning({ id: contracts.id });
    if (claimed.length === 0) return false;
    await tx.insert(integrationEvents).values({
      eventType: "CONTRACT_EXPIRING",
      payload: {
        to: [row.ownerEmail],
        contractId: row.id,
        number: row.number,
        title: row.title,
        supplier: row.supplierName,
        noticeDeadline: deadline,
        deadlinePassed: deadline < today,
        endDate: timeline.currentEnd,
        daysToDeadline: timeline.daysToDeadline,
        hasNoticePeriod: (row.noticePeriodDays ?? 0) > 0,
        autoRenew: row.autoRenew,
      },
    });
    return true;
  });
}
