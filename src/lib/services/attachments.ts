import { and, desc, eq, or, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { attachments, contracts, invoices, purchaseOrders, requisitions, users } from "@/lib/db/schema";
import { CONTRACT_FULL_ROLES, canSeeContractTerms } from "@/domain/contracts";
import { DomainError } from "./p2p";
import { audit, type DbOrTx } from "./p2p/shared";
import type { FileStore } from "@/lib/storage/file-store";
import { createFileStoreFromEnv } from "@/lib/storage/create-file-store";
import { summariseEInvoiceUpload } from "./einvoice-check";

const MAX_BYTES = 10 * 1024 * 1024;
const ALLOWED_MIME = new Set([
  "application/pdf",
  "image/png",
  "image/jpeg",
  "image/webp",
  "text/plain",
  "application/zip",
  "application/xml",
  "text/xml",
]);

export type AttachmentEntityType = "requisition" | "purchase_order" | "invoice" | "contract";

let defaultStore: FileStore | null = null;

function getDefaultStore(): FileStore {
  defaultStore ??= createFileStoreFromEnv();
  return defaultStore;
}

export function setFileStoreForTesting(store: FileStore): void {
  defaultStore = store;
}

export interface AttachmentActor {
  id: string;
  role: string;
}

const CONTRACT_ROLES = new Set<string>(CONTRACT_FULL_ROLES);

/** Contract documents are for ADMIN, FINANCE and the contract's owner. */
export function canAccessContractFiles(actor: AttachmentActor, ownerUserId: string): boolean {
  return canSeeContractTerms(actor, ownerUserId);
}

/** Locks the contract row so a concurrent delete, terminate or upload serializes with this one. */
async function lockContract(tx: DbOrTx, contractId: string, actor: AttachmentActor, mode: "upload" | "delete") {
  const [row] = await tx.select().from(contracts).where(eq(contracts.id, contractId)).for("update");
  if (!row) throw new DomainError("NOT_FOUND", `contract ${contractId} does not exist`);
  if (!canAccessContractFiles(actor, row.ownerUserId)) {
    throw new DomainError("FORBIDDEN", "Contract documents are limited to ADMIN, FINANCE and the contract owner");
  }
  if (mode === "upload" && row.status === "TERMINATED") {
    throw new DomainError("INVALID_STATE", "Documents cannot be added to a terminated contract");
  }
  if (mode === "delete" && row.status !== "DRAFT" && !CONTRACT_ROLES.has(actor.role)) {
    throw new DomainError("FORBIDDEN", "Only ADMIN or FINANCE can delete documents of an active or terminated contract");
  }
  return row;
}

async function assertEntityExists(
  entityType: AttachmentEntityType,
  entityId: string,
  tx: typeof db,
): Promise<void> {
  switch (entityType) {
    case "requisition": {
      const [row] = await tx.select().from(requisitions).where(eq(requisitions.id, entityId));
      if (!row) break;
      return;
    }
    case "purchase_order": {
      const [row] = await tx.select().from(purchaseOrders).where(eq(purchaseOrders.id, entityId));
      if (!row) break;
      return;
    }
    case "invoice": {
      const [row] = await tx.select().from(invoices).where(eq(invoices.id, entityId));
      if (!row) break;
      return;
    }
    case "contract": {
      const [row] = await tx.select().from(contracts).where(eq(contracts.id, entityId));
      if (!row) break;
      return;
    }
  }
  throw new DomainError("NOT_FOUND", `${entityType} ${entityId} does not exist`);
}

export interface UploadInput {
  content: Buffer;
  filename: string;
  mimeType: string;
  entityType: AttachmentEntityType;
  entityId: string;
  actorUserId: string;
}

export async function uploadAttachment(
  input: UploadInput,
  store: FileStore = getDefaultStore(),
) {
  if (!ALLOWED_MIME.has(input.mimeType)) {
    throw new DomainError(
      "VALIDATION",
      `MIME type ${input.mimeType} is not allowed (allowed: pdf, png, jpeg, webp, txt, zip, xml)`,
    );
  }
  if (input.content.length === 0) {
    throw new DomainError("VALIDATION", "Cannot upload an empty file");
  }
  if (input.content.length > MAX_BYTES) {
    throw new DomainError("VALIDATION", "File exceeds the 10 MB limit");
  }

  const [actor] = await db.select().from(users).where(eq(users.id, input.actorUserId));
  if (!actor) throw new DomainError("NOT_FOUND", "Unknown user");
  if (input.entityType !== "contract") await assertEntityExists(input.entityType, input.entityId, db);

  // Computed from the uploaded bytes only; nothing the browser sends can set it. Null when the file is no readable e-invoice.
  const einvoiceCheck = input.entityType === "invoice" ? await summariseEInvoiceUpload(input.actorUserId, input.content) : null;
  const storageKey = await store.put(input.content);
  try {
    return await db.transaction(async (tx) => {
      if (input.entityType === "contract") await lockContract(tx, input.entityId, actor, "upload");
      const [row] = await tx
        .insert(attachments)
        .values({
          entityType: input.entityType,
          entityId: input.entityId,
          filename: input.filename,
          mimeType: input.mimeType,
          sizeBytes: input.content.length,
          storageKey,
          uploadedByUserId: input.actorUserId,
          einvoiceCheck,
        })
        .returning();
      return row;
    });
  } catch (error) {
    await store.delete(storageKey).catch(() => {});
    throw error;
  }
}

export async function listAttachments(actor: AttachmentActor) {
  const visible = CONTRACT_ROLES.has(actor.role)
    ? undefined
    : or(
        sql`${attachments.entityType} <> 'contract'`,
        sql`${attachments.entityId} IN (SELECT id FROM contracts WHERE owner_user_id = ${actor.id})`,
      );
  return db
    .select({
      id: attachments.id,
      entityType: attachments.entityType,
      entityId: attachments.entityId,
      filename: attachments.filename,
      mimeType: attachments.mimeType,
      sizeBytes: attachments.sizeBytes,
      storageKey: attachments.storageKey,
      uploadedByUserId: attachments.uploadedByUserId,
      createdAt: attachments.createdAt,
    })
    .from(attachments)
    .where(visible)
    .orderBy(desc(attachments.createdAt))
    .limit(100);
}

async function assertContractFileAccess(row: { entityType: string; entityId: string }, actor: AttachmentActor) {
  if (row.entityType !== "contract") return;
  const [contract] = await db.select({ owner: contracts.ownerUserId }).from(contracts).where(eq(contracts.id, row.entityId));
  if (!contract || !canAccessContractFiles(actor, contract.owner)) {
    throw new DomainError("FORBIDDEN", "Contract documents are limited to ADMIN, FINANCE and the contract owner");
  }
}

export async function getAttachmentContent(
  attachmentId: string,
  actor: AttachmentActor,
  store: FileStore = getDefaultStore(),
) {
  const [row] = await db.select().from(attachments).where(eq(attachments.id, attachmentId));
  if (!row) throw new DomainError("NOT_FOUND", "Attachment not found");
  await assertContractFileAccess(row, actor);
  return { row, content: await store.get(row.storageKey) };
}

export async function deleteAttachment(
  attachmentId: string,
  actorUserId: string,
  store: FileStore = getDefaultStore(),
): Promise<void> {
  const [actor] = await db.select().from(users).where(eq(users.id, actorUserId));
  if (!actor) throw new DomainError("NOT_FOUND", "Unknown user");

  const [row] = await db.select().from(attachments).where(eq(attachments.id, attachmentId));
  if (!row) throw new DomainError("NOT_FOUND", "Attachment not found");

  if (row.entityType === "contract") {
    await deleteContractDocument(row.id, row.entityId, actor, store);
    return;
  }
  if (row.uploadedByUserId !== actorUserId && actor.role !== "ADMIN") {
    throw new DomainError("FORBIDDEN", "Only the uploader or an admin can delete this attachment");
  }
  await store.delete(row.storageKey);
  await db.delete(attachments).where(eq(attachments.id, attachmentId));
}

/** Contract row lock, role and status rule, row delete and audit in one transaction; the stored file goes after the commit. */
async function deleteContractDocument(attachmentId: string, contractId: string, actor: AttachmentActor, store: FileStore) {
  const removed = await db.transaction(async (tx) => {
    await lockContract(tx, contractId, actor, "delete");
    const [row] = await tx.delete(attachments).where(eq(attachments.id, attachmentId)).returning();
    if (!row) throw new DomainError("NOT_FOUND", "Attachment not found");
    await audit(tx, "contract", contractId, "DOCUMENT_DELETED", actor.id, { filename: row.filename });
    return row;
  });
  await purgeStoredFiles([removed.storageKey], store);
}

/** Removes every attachment row of an entity inside the caller's transaction; returns the storage keys to purge after commit. */
export async function removeEntityAttachments(tx: DbOrTx, entityType: AttachmentEntityType, entityId: string): Promise<string[]> {
  const rows = await tx
    .delete(attachments)
    .where(and(eq(attachments.entityType, entityType), eq(attachments.entityId, entityId)))
    .returning({ key: attachments.storageKey });
  return rows.map((r) => r.key);
}

export async function purgeStoredFiles(keys: string[], store: FileStore = getDefaultStore()): Promise<void> {
  await Promise.all(keys.map((key) => store.delete(key).catch((e) => console.error("Stored file not removed", key, e instanceof Error ? e.name : "Error"))));
}
