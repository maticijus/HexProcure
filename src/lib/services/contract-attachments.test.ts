import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { db, pool } from "@/lib/db";
import { attachments, auditEvents } from "@/lib/db/schema";
import { seedOrg, truncateAll } from "@/lib/testing/seed";
import type { FileStore } from "@/lib/storage/file-store";
import { deleteAttachment, getAttachmentContent, listAttachments, setFileStoreForTesting, uploadAttachment } from "./attachments";
import { activateContract, createContract, terminateContract } from "./contracts";

const files = new Map<string, Buffer>();
const store: FileStore = {
  async put(content) {
    const key = crypto.randomUUID();
    files.set(key, content);
    return key;
  },
  async get(key) {
    return files.get(key)!;
  },
  async delete(key) {
    files.delete(key);
  },
};

let org: Awaited<ReturnType<typeof seedOrg>>;
let contractId: string;
beforeEach(async () => {
  files.clear();
  setFileStoreForTesting(store);
  await truncateAll();
  org = await seedOrg();
  const c = await createContract(
    {
      supplierId: org.supplier.id, title: "NDA", type: "NDA", startDate: "2026-01-01", endDate: null, noticePeriodDays: null,
      autoRenew: false, renewalTermMonths: null, totalValueMinor: null, currency: "EUR", ownerUserId: org.requester.id,
      costCenterId: null, notes: null,
    },
    org.finance.id,
  );
  contractId = c.id;
});
afterAll(async () => {
  await pool.end();
});

const upload = (actorUserId: string, entityId = contractId) =>
  uploadAttachment({
    content: Buffer.from("%PDF-1.4"), filename: "signed.pdf", mimeType: "application/pdf", entityType: "contract", entityId, actorUserId,
  });

describe("contract documents", () => {
  it("lets ADMIN, FINANCE and the contract owner upload, and refuses everyone else", async () => {
    await expect(upload(org.finance.id)).resolves.toBeTruthy();
    await expect(upload(org.requester.id)).resolves.toBeTruthy();
    await expect(upload(org.manager.id)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(files.size).toBe(2);
  });

  it("refuses uploads to terminated and unknown contracts without leaving a stored file", async () => {
    await expect(upload(org.finance.id, crypto.randomUUID())).rejects.toMatchObject({ code: "NOT_FOUND" });
    await activateContract(contractId, org.finance.id);
    await terminateContract(contractId, "done", org.finance.id);
    await expect(upload(org.finance.id)).rejects.toMatchObject({ code: "INVALID_STATE" });
    expect(files.size).toBe(0);
  });

  it("limits download to ADMIN, FINANCE and the owner", async () => {
    const att = await upload(org.finance.id);
    expect((await getAttachmentContent(att.id, org.requester)).content.toString()).toBe("%PDF-1.4");
    expect((await getAttachmentContent(att.id, org.finance)).row.id).toBe(att.id);
    await expect(getAttachmentContent(att.id, org.manager)).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("limits delete to ADMIN, FINANCE and the owner, not just the uploader", async () => {
    const att = await upload(org.requester.id);
    await expect(deleteAttachment(att.id, org.manager.id)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await deleteAttachment(att.id, org.finance.id);
    expect(files.size).toBe(0);
  });

  it("hides contract files from the attachment list of other roles", async () => {
    await upload(org.finance.id);
    expect((await listAttachments(org.manager)).map((a) => a.filename)).toEqual([]);
    expect((await listAttachments(org.requester)).map((a) => a.filename)).toEqual(["signed.pdf"]);
    expect((await listAttachments(org.finance)).map((a) => a.filename)).toEqual(["signed.pdf"]);
  });
});

describe("deleting a contract document", () => {
  it("refuses the owner once the contract is ACTIVE or TERMINATED, while FINANCE can, with an audit row", async () => {
    const att = await upload(org.finance.id);
    await activateContract(contractId, org.finance.id);
    await expect(deleteAttachment(att.id, org.requester.id)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(files.size).toBe(1);
    await terminateContract(contractId, "done", org.finance.id);
    await expect(deleteAttachment(att.id, org.requester.id)).rejects.toMatchObject({ code: "FORBIDDEN" });

    await deleteAttachment(att.id, org.finance.id);
    expect(files.size).toBe(0);
    const events = await db.select().from(auditEvents).where(eq(auditEvents.entityId, contractId));
    const deleted = events.find((e) => e.action === "DOCUMENT_DELETED");
    expect(deleted).toMatchObject({ entityType: "contract", actorUserId: org.finance.id, payload: { filename: "signed.pdf" } });
  });

  it("lets the owner delete while the contract is still a DRAFT", async () => {
    const att = await upload(org.requester.id);
    await deleteAttachment(att.id, org.requester.id);
    expect(await db.select().from(attachments).where(eq(attachments.id, att.id))).toEqual([]);
  });

  it("serialises with a status change: delete waiting on the row lock sees the contract already ACTIVE", async () => {
    const att = await upload(org.requester.id);
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT id FROM contracts WHERE id = $1 FOR UPDATE", [contractId]);
      await client.query("UPDATE contracts SET status = 'ACTIVE' WHERE id = $1", [contractId]);
      const outcome = deleteAttachment(att.id, org.requester.id).then(() => "ok", (e: { code: string }) => e.code);
      await new Promise((r) => setTimeout(r, 200));
      await client.query("COMMIT");
      expect(await outcome).toBe("FORBIDDEN");
    } finally {
      client.release();
    }
    expect(await db.select().from(attachments).where(eq(attachments.id, att.id))).toHaveLength(1);
    expect(files.size).toBe(1);
  });

  it("logs a failed file removal after the commit instead of throwing", async () => {
    const att = await upload(org.finance.id);
    const failing: FileStore = { ...store, delete: async () => { throw new Error("disk gone"); } };
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(deleteAttachment(att.id, org.finance.id, failing)).resolves.toBeUndefined();
    expect(log).toHaveBeenCalled();
    log.mockRestore();
    expect(await db.select().from(attachments).where(eq(attachments.id, att.id))).toEqual([]);
  });
});
