import { createHash, randomUUID } from "node:crypto";
import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { invoices, paymentFileItems, paymentFiles, supplierBankDetails, suppliers, users } from "@/lib/db/schema";
import { addDaysIso, isValidIsoDate } from "@/domain/dates";
import { isValidIban, normalizeIban } from "@/domain/iban";
import { buildPain001 } from "@/domain/pain001";
import { fileState, mayCancel, mayMarkSent, mayRelease } from "@/domain/payment-file";
import { sepaText } from "@/domain/sepa-text";
import { readDebtorConfig } from "@/lib/payments/debtor-config";
import { isUuid } from "@/lib/ids";
import { todayIso } from "@/lib/timezone";
import type { FileStore } from "@/lib/storage/file-store";
import { createFileStoreFromEnv } from "@/lib/storage/create-file-store";
import { assertFinanceOrAdmin } from "./p2p/invoice-payment";
import { assertSession, audit, DomainError, pgError, pgErrorCode, type Tx } from "./p2p/shared";
import { loadOpenInvoices, type OpenInvoice } from "./payables";

const SESSION_ONLY = "Payment files can only be used in a FINANCE or ADMIN session, not with an API token";
const MAX_INVOICES = 500;
const MAX_MINOR = 99_999_999_999;
/** Text from the database is cut before the builder sees it: a huge name costs nothing then. */
const TEXT_BOUND = 500;

let defaultStore: FileStore | null = null;
const store = (): FileStore => (defaultStore ??= createFileStoreFromEnv());
export function setPaymentFileStoreForTesting(s: FileStore): void {
  defaultStore = s;
}

export interface CreatePaymentFileInput {
  invoiceIds: string[];
  executionDate: string;
}
type Problem = { invoiceId: string; rule: string };

const invalid = (rule: string, message: string) => new DomainError("VALIDATION", message, { rule });

function checkInput(input: CreatePaymentFileInput): string[] {
  const ids = input?.invoiceIds;
  if (!Array.isArray(ids) || ids.length === 0) throw invalid("NO_INVOICES", "Choose at least one invoice");
  if (ids.length > MAX_INVOICES) throw invalid("TOO_MANY_INVOICES", `A payment file holds at most ${MAX_INVOICES} invoices`);
  if (!ids.every((id) => typeof id === "string" && isUuid(id))) throw invalid("INVOICE_ID_INVALID", "Every invoice id must be a UUID");
  if (new Set(ids).size !== ids.length) throw invalid("DUPLICATE_INVOICE", "An invoice can be chosen once");
  const date = input.executionDate;
  const today = todayIso();
  if (typeof date !== "string" || !isValidIsoDate(date) || date < today || date > addDaysIso(today, 365)) {
    throw invalid("EXECUTION_DATE_INVALID", "executionDate must be a calendar date from today to 365 days ahead");
  }
  return ids;
}

type BankRow = typeof supplierBankDetails.$inferSelect;

/** Every rule that keeps an open invoice out of a file. One list for the export and for the page. */
function exportRules(inv: OpenInvoice, supplierArchived: boolean, b: BankRow | undefined): string[] {
  const rules: string[] = [];
  if (inv.currency !== "EUR") rules.push("CURRENCY_NOT_EUR");
  if (supplierArchived) rules.push("SUPPLIER_ARCHIVED");
  if (!b) rules.push("BANK_DETAILS_MISSING");
  else if (!b.confirmedAt) rules.push("BANK_DETAILS_UNCONFIRMED");
  else if (!isValidIban(b.iban)) rules.push("BANK_DETAILS_INVALID");
  if (!inv.taxKnown) rules.push("AMOUNT_UNKNOWN");
  else if (inv.openMinor <= 0) rules.push("NOTHING_TO_PAY");
  else if (inv.openMinor > MAX_MINOR) rules.push("AMOUNT_OUT_OF_RANGE");
  if (sepaText(inv.supplierName.slice(0, TEXT_BOUND), 70) === "") rules.push("CREDITOR_NAME_EMPTY");
  return rules;
}

async function supplierState(tx: Tx, supplierIds: string[]) {
  if (supplierIds.length === 0) return { archived: new Map<string, boolean>(), bank: new Map<string, BankRow>() };
  const supplierRows = await tx.select({ id: suppliers.id, archivedAt: suppliers.archivedAt }).from(suppliers).where(inArray(suppliers.id, supplierIds));
  const bankRows = await tx.select().from(supplierBankDetails).where(inArray(supplierBankDetails.supplierId, supplierIds));
  return { archived: new Map(supplierRows.map((s) => [s.id, s.archivedAt !== null])), bank: new Map(bankRows.map((b) => [b.supplierId, b])) };
}

/** The UNPAID open invoices for the export page, each with the rules that would refuse it. No IBAN leaves here. */
export async function listExportableInvoices(actorUserId: string) {
  assertSession(SESSION_ONLY);
  return db.transaction(async (tx) => {
    await assertFinanceOrAdmin(tx, actorUserId);
    const { items } = await loadOpenInvoices(tx);
    const open = items.filter((i) => i.paymentStatus === "UNPAID");
    const { archived, bank } = await supplierState(tx, [...new Set(open.map((i) => i.supplierId))]);
    return open.map((i) => {
      const b = bank.get(i.supplierId);
      return {
        id: i.id,
        number: i.number,
        supplierName: i.supplierName,
        currency: i.currency,
        dueDate: i.dueDate,
        openMinor: i.openMinor,
        bankStatus: (!b ? "MISSING" : b.confirmedAt ? "CONFIRMED" : "UNCONFIRMED") as "MISSING" | "UNCONFIRMED" | "CONFIRMED",
        rules: exportRules(i, archived.get(i.supplierId) === true, b),
      };
    });
  });
}

function refuse(problems: Problem[]): never {
  const onlyMissing = problems.every((p) => p.rule === "INVOICE_NOT_FOUND");
  throw new DomainError(onlyMissing ? "NOT_FOUND" : "INVALID_STATE", "The payment file was not written; see the problems", { problems });
}

/** One UPDATE is the lock: an invoice another export holds, or one that is not open, matches no row. */
async function lockInvoices(tx: Tx, ids: string[]): Promise<{ locked: Set<string>; problems: Problem[] }> {
  const locked = await tx
    .update(invoices)
    .set({ paymentStatus: "SCHEDULED" })
    .where(and(inArray(invoices.id, ids), eq(invoices.kind, "INVOICE"), eq(invoices.status, "APPROVED"), eq(invoices.paymentStatus, "UNPAID")))
    .returning({ id: invoices.id });
  const got = new Set(locked.map((r) => r.id));
  if (got.size === ids.length) return { locked: got, problems: [] };
  const missing = ids.filter((id) => !got.has(id));
  const rows = await tx.select({ id: invoices.id, kind: invoices.kind, status: invoices.status, paymentStatus: invoices.paymentStatus }).from(invoices).where(inArray(invoices.id, missing));
  const byId = new Map(rows.map((r) => [r.id, r]));
  return {
    locked: got,
    problems: missing.map((invoiceId) => {
      const r = byId.get(invoiceId);
      const rule = !r ? "INVOICE_NOT_FOUND" : r.kind !== "INVOICE" ? "NOT_AN_INVOICE" : r.status !== "APPROVED" ? "INVOICE_NOT_APPROVED" : r.paymentStatus === "PAID" ? "INVOICE_ALREADY_PAID" : "INVOICE_ALREADY_SCHEDULED";
      return { invoiceId, rule };
    }),
  };
}

export async function createPaymentFile(input: CreatePaymentFileInput, actorUserId: string) {
  assertSession(SESSION_ONLY);
  let key: string | null = null;
  try {
    return await db.transaction(async (tx) => {
      await assertFinanceOrAdmin(tx, actorUserId);
      const ids = checkInput(input);
      const debtor = readDebtorConfig(process.env);
      const { locked, problems: lockProblems } = await lockInvoices(tx, [...ids].sort());

      const { items: open } = await loadOpenInvoices(tx, { invoiceIds: [...locked], limit: MAX_INVOICES });
      if (open.length !== locked.size) throw new Error("payment file: locked invoice not loaded");
      const openById = new Map(open.map((i) => [i.id, i]));
      const { archived, bank } = await supplierState(tx, [...new Set(open.map((i) => i.supplierId))]);

      const problems: Problem[] = [...lockProblems];
      const lines: { invoiceId: string; number: string; name: string; iban: string; amountMinor: number }[] = [];
      for (const invoiceId of ids) {
        const inv = openById.get(invoiceId);
        if (!inv) continue;
        const b = bank.get(inv.supplierId);
        const rules = exportRules(inv, archived.get(inv.supplierId) === true, b);
        for (const rule of rules) problems.push({ invoiceId, rule });
        if (rules.length === 0 && b) lines.push({ invoiceId, number: inv.number.slice(0, TEXT_BOUND), name: inv.supplierName.slice(0, TEXT_BOUND), iban: normalizeIban(b.iban), amountMinor: inv.openMinor });
      }
      if (problems.length) refuse(problems);

      const fileId = randomUUID();
      const built = lines.map((l) => ({ ...l, itemId: randomUUID() }));
      const xml = buildPain001({
        messageId: fileId.replaceAll("-", ""),
        createdAt: `${new Date().toISOString().slice(0, 19)}Z`,
        executionDate: input.executionDate,
        debtor,
        payments: built.map((l) => ({ endToEndId: l.itemId.replaceAll("-", ""), amountMinor: l.amountMinor, creditorName: l.name, creditorIban: l.iban, remittance: l.number })),
      });
      const bytes = Buffer.from(xml, "utf8");
      const totalMinor = built.reduce((sum, l) => sum + l.amountMinor, 0);

      key = await store().put(bytes, `pain001-${fileId}.xml`);
      await tx.insert(paymentFiles).values({
        id: fileId,
        createdByUserId: actorUserId,
        executionDate: input.executionDate,
        currency: "EUR",
        totalMinor,
        itemCount: built.length,
        storageKey: key,
        sha256: createHash("sha256").update(bytes).digest("hex"),
        sizeBytes: bytes.length,
      });
      try {
        await tx.insert(paymentFileItems).values(built.map((l) => ({ id: l.itemId, paymentFileId: fileId, invoiceId: l.invoiceId, amountMinor: l.amountMinor, ibanLast4: l.iban.slice(-4) })));
      } catch (error) {
        if (pgError(error).constraint === "payment_file_items_live_invoice_uq") refuse(built.map((l) => ({ invoiceId: l.invoiceId, rule: "INVOICE_ALREADY_SCHEDULED" })));
        // The driver error carries the statement parameters; only the Postgres code leaves.
        throw new Error(`Payment file items database error ${pgErrorCode(error) ?? ""}`.trim());
      }
      await audit(tx, "payment_file", fileId, "PAYMENT_FILE_EXPORTED", actorUserId, { itemCount: built.length, totalMinor, executionDate: input.executionDate });
      for (const l of built) await audit(tx, "invoice", l.invoiceId, "PAYMENT_SCHEDULED", actorUserId, { paymentFileId: fileId, amountMinor: l.amountMinor });
      return {
        id: fileId,
        executionDate: input.executionDate,
        currency: "EUR",
        itemCount: built.length,
        totalMinor,
        items: built.map((l) => ({ invoiceId: l.invoiceId, amountMinor: l.amountMinor, ibanLast4: l.iban.slice(-4) })),
      };
    });
  } catch (error) {
    if (key) await store().delete(key).catch(() => console.error("[payment-files] stored file not deleted", key));
    throw error;
  }
}

const listed = {
  id: paymentFiles.id,
  createdAt: paymentFiles.createdAt,
  executionDate: paymentFiles.executionDate,
  currency: paymentFiles.currency,
  totalMinor: paymentFiles.totalMinor,
  itemCount: paymentFiles.itemCount,
  sha256: paymentFiles.sha256,
  cancelledAt: paymentFiles.cancelledAt,
  sentAt: paymentFiles.sentAt,
  liveItemCount: sql<number>`(SELECT count(*)::int FROM payment_file_items pfi WHERE pfi.payment_file_id = payment_files.id AND pfi.released_at IS NULL)`,
};

export async function listPaymentFiles(page: { limit: number; offset: number }, actorUserId: string) {
  assertSession(SESSION_ONLY);
  return db.transaction(async (tx) => {
    await assertFinanceOrAdmin(tx, actorUserId);
    return tx.select(listed).from(paymentFiles).orderBy(desc(paymentFiles.createdAt), desc(paymentFiles.id)).limit(page.limit).offset(page.offset);
  });
}

const itemColumns = {
  id: paymentFileItems.id,
  invoiceId: paymentFileItems.invoiceId,
  invoiceNumber: invoices.number,
  supplierName: suppliers.name,
  amountMinor: paymentFileItems.amountMinor,
  ibanLast4: paymentFileItems.ibanLast4,
  releasedAt: paymentFileItems.releasedAt,
  releasedByUserId: paymentFileItems.releasedByUserId,
  releaseReason: paymentFileItems.releaseReason,
  paymentStatus: invoices.paymentStatus,
};

/** The items of several files in one query, for the payments page. Same fields as getPaymentFile per item, plus the file id. */
export async function listPaymentFileItems(fileIds: string[], actorUserId: string) {
  assertSession(SESSION_ONLY);
  return db.transaction(async (tx) => {
    await assertFinanceOrAdmin(tx, actorUserId);
    if (fileIds.length === 0) return [];
    return tx
      .select({ ...itemColumns, paymentFileId: paymentFileItems.paymentFileId })
      .from(paymentFileItems)
      .innerJoin(invoices, eq(invoices.id, paymentFileItems.invoiceId))
      .innerJoin(suppliers, eq(suppliers.id, invoices.supplierId))
      .where(inArray(paymentFileItems.paymentFileId, fileIds))
      .orderBy(invoices.number);
  });
}

export async function getPaymentFile(id: string, actorUserId: string) {
  assertSession(SESSION_ONLY);
  return db.transaction(async (tx) => {
    await assertFinanceOrAdmin(tx, actorUserId);
    const [file] = await tx.select({ ...listed, sentByUserId: paymentFiles.sentByUserId }).from(paymentFiles).where(eq(paymentFiles.id, id));
    if (!file) throw new DomainError("NOT_FOUND", "Payment file not found");
    const items = await tx
      .select(itemColumns)
      .from(paymentFileItems)
      .innerJoin(invoices, eq(invoices.id, paymentFileItems.invoiceId))
      .innerJoin(suppliers, eq(suppliers.id, invoices.supplierId))
      .where(eq(paymentFileItems.paymentFileId, id))
      .orderBy(invoices.number);
    return { ...file, items };
  });
}

/** Always the stored bytes, never a rebuild. A hash mismatch is a plain Error: the answer is 500 and nothing is served. */
export async function getPaymentFileContent(id: string, actorUserId: string): Promise<Buffer> {
  assertSession(SESSION_ONLY);
  return db.transaction(async (tx) => {
    await assertFinanceOrAdmin(tx, actorUserId);
    const [file] = await tx.select().from(paymentFiles).where(eq(paymentFiles.id, id));
    if (!file) throw new DomainError("NOT_FOUND", "Payment file not found");
    if (file.cancelledAt) throw new DomainError("INVALID_STATE", "A cancelled payment file cannot be downloaded", { rule: "PAYMENT_FILE_CANCELLED" });
    const bytes = await store().get(file.storageKey);
    if (createHash("sha256").update(bytes).digest("hex") !== file.sha256) throw new Error(`Stored payment file ${id} does not match its hash`);
    await audit(tx, "payment_file", id, "PAYMENT_FILE_DOWNLOADED", actorUserId, { sizeBytes: file.sizeBytes });
    return bytes;
  });
}

/** assertFinanceOrAdmin with one read, handing back the role for the domain predicates. */
async function financeOrAdminRole(tx: Tx, actorUserId: string): Promise<string> {
  const [actor] = await tx.select({ role: users.role }).from(users).where(eq(users.id, actorUserId));
  if (!actor || (actor.role !== "FINANCE" && actor.role !== "ADMIN")) throw new DomainError("FORBIDDEN", "Requires FINANCE or ADMIN role");
  return actor.role;
}

export async function cancelPaymentFile(id: string, actorUserId: string) {
  assertSession(SESSION_ONLY);
  return db.transaction(async (tx) => {
    const role = await financeOrAdminRole(tx, actorUserId);
    const [file] = await tx.select().from(paymentFiles).where(eq(paymentFiles.id, id)).for("update");
    if (!file) throw new DomainError("NOT_FOUND", "Payment file not found");
    if (file.cancelledAt) return { id, cancelledAt: file.cancelledAt };
    if (!mayCancel(file, role)) throw new DomainError("INVALID_STATE", "This file is marked as sent to the bank. Release its invoices one by one", { rule: "PAYMENT_FILE_SENT" });
    const items = await tx.select({ invoiceId: paymentFileItems.invoiceId }).from(paymentFileItems).where(and(eq(paymentFileItems.paymentFileId, id), isNull(paymentFileItems.releasedAt)));
    const invoiceIds = items.map((i) => i.invoiceId);
    const rows = await tx.select({ id: invoices.id, paymentStatus: invoices.paymentStatus }).from(invoices).where(inArray(invoices.id, invoiceIds)).for("update");
    if (rows.some((r) => r.paymentStatus === "PAID")) throw new DomainError("INVALID_STATE", "A payment of this file is recorded. Undo the payment first", { rule: "PAYMENT_FILE_HAS_PAID_INVOICE" });
    const now = new Date();
    await tx.update(paymentFiles).set({ cancelledAt: now, cancelledByUserId: actorUserId }).where(eq(paymentFiles.id, id));
    await tx.update(paymentFileItems).set({ releasedAt: now }).where(and(eq(paymentFileItems.paymentFileId, id), isNull(paymentFileItems.releasedAt)));
    await tx.update(invoices).set({ paymentStatus: "UNPAID" }).where(and(inArray(invoices.id, invoiceIds), eq(invoices.paymentStatus, "SCHEDULED")));
    await audit(tx, "payment_file", id, "PAYMENT_FILE_CANCELLED", actorUserId, { itemCount: invoiceIds.length });
    return { id, cancelledAt: now };
  });
}

/** The mark has no undo: it exists to stop a cancel of bytes the bank may already hold. */
export async function markPaymentFileSent(id: string, actorUserId: string) {
  assertSession(SESSION_ONLY);
  return db.transaction(async (tx) => {
    const role = await financeOrAdminRole(tx, actorUserId);
    const [file] = await tx.select().from(paymentFiles).where(eq(paymentFiles.id, id)).for("update");
    if (!file) throw new DomainError("NOT_FOUND", "Payment file not found");
    if (!mayMarkSent(file, role)) {
      if (fileState(file) === "CANCELLED") throw new DomainError("INVALID_STATE", "A cancelled payment file cannot be marked as sent", { rule: "PAYMENT_FILE_CANCELLED" });
      throw new DomainError("INVALID_STATE", "This file is already marked as sent to the bank", { rule: "PAYMENT_FILE_ALREADY_SENT" });
    }
    const now = new Date();
    await tx.update(paymentFiles).set({ sentAt: now, sentByUserId: actorUserId }).where(eq(paymentFiles.id, id));
    await audit(tx, "payment_file", id, "PAYMENT_FILE_SENT", actorUserId, { from: "LIVE", to: "SENT" });
    return { id, sentAt: now };
  });
}

const MAX_REASON = 500;

/** Locks in the order of the cancel: the file row, then the invoice row. The file, its bytes and its totals stay as they were. */
export async function releasePaymentFileItem(fileId: string, itemId: string, input: { reason: string }, actorUserId: string) {
  assertSession(SESSION_ONLY);
  return db.transaction(async (tx) => {
    const role = await financeOrAdminRole(tx, actorUserId);
    const reason = typeof input?.reason === "string" ? input.reason.trim() : "";
    if (reason.length < 1 || reason.length > MAX_REASON) throw invalid("REASON_INVALID", `A reason of 1 to ${MAX_REASON} characters is required`);
    const [file] = await tx.select().from(paymentFiles).where(eq(paymentFiles.id, fileId)).for("update");
    if (!file) throw new DomainError("NOT_FOUND", "Payment file item not found");
    const [item] = await tx.select().from(paymentFileItems).where(and(eq(paymentFileItems.id, itemId), eq(paymentFileItems.paymentFileId, fileId)));
    if (!item) throw new DomainError("NOT_FOUND", "Payment file item not found");
    const notScheduled = () => new DomainError("INVALID_STATE", "The invoice is not scheduled for payment", { rule: "INVOICE_NOT_SCHEDULED" });
    const assertReleasable = (paymentStatus: string) => {
      const release = mayRelease(file, item, { paymentStatus }, role);
      if (release.ok) return;
      if (release.reason === "CANCELLED") throw new DomainError("INVALID_STATE", "A cancelled payment file has nothing to release", { rule: "PAYMENT_FILE_CANCELLED" });
      if (release.reason === "NOT_SENT") throw new DomainError("INVALID_STATE", "Cancel the file instead; a single invoice is released only from a file marked as sent", { rule: "PAYMENT_FILE_NOT_SENT" });
      if (release.reason === "RELEASED") throw new DomainError("INVALID_STATE", "This item is already released", { rule: "ITEM_ALREADY_RELEASED" });
      if (release.reason === "PAID") throw new DomainError("INVALID_STATE", "The invoice is paid. Undo the payment first", { rule: "INVOICE_PAID" });
      throw notScheduled();
    };
    // The file and the item are judged first, as if the invoice were SCHEDULED, so their refusals do not wait on the invoice row.
    assertReleasable("SCHEDULED");
    const [inv] = await tx.select({ paymentStatus: invoices.paymentStatus }).from(invoices).where(eq(invoices.id, item.invoiceId)).for("update");
    assertReleasable(inv?.paymentStatus ?? "");
    const [moved] = await tx
      .update(invoices)
      .set({ paymentStatus: "UNPAID" })
      .where(and(eq(invoices.id, item.invoiceId), eq(invoices.paymentStatus, "SCHEDULED")))
      .returning({ id: invoices.id });
    if (!moved) throw notScheduled();
    const now = new Date();
    await tx.update(paymentFileItems).set({ releasedAt: now, releasedByUserId: actorUserId, releaseReason: reason }).where(eq(paymentFileItems.id, itemId));
    await audit(tx, "payment_file", fileId, "PAYMENT_FILE_ITEM_RELEASED", actorUserId, { itemId, invoiceId: item.invoiceId, reason, from: "LIVE", to: "RELEASED" });
    await audit(tx, "invoice", item.invoiceId, "PAYMENT_RELEASED", actorUserId, { from: "SCHEDULED", to: "UNPAID", paymentFileId: fileId });
    return { id: itemId, paymentFileId: fileId, invoiceId: item.invoiceId, releasedAt: now };
  });
}
