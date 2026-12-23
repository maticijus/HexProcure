import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import pg from "pg";
import { db, pool } from "@/lib/db";
import { auditEvents, invoiceLines, invoices, paymentFileItems, paymentFiles, supplierBankDetails, users } from "@/lib/db/schema";
import { seedOrg, truncateAll } from "@/lib/testing/seed";
import { testIban } from "@/lib/testing/iban";
import { runWithToken } from "@/lib/services/actor-context";
import { DomainError, recordInvoicePayment, revertInvoicePayment } from "@/lib/services/p2p";
import { pgErrorCode } from "@/lib/services/p2p/shared";
import type { FileStore } from "@/lib/storage/file-store";
import * as paymentFileDomain from "@/domain/payment-file";
import { todayIso } from "@/lib/timezone";
import { addDaysIso } from "@/domain/dates";
import {
  cancelPaymentFile,
  createPaymentFile,
  getPaymentFile,
  getPaymentFileContent,
  listPaymentFiles,
  markPaymentFileSent,
  releasePaymentFileItem,
  setPaymentFileStoreForTesting,
} from "./payment-files";

vi.mock("@/domain/payment-file", async (orig) => {
  const m = await orig<typeof import("@/domain/payment-file")>();
  return { ...m, mayCancel: vi.fn(m.mayCancel), mayMarkSent: vi.fn(m.mayMarkSent), mayRelease: vi.fn(m.mayRelease) };
});

const IBAN = testIban("DE", "000000000000000001");
const DEBTOR_IBAN = testIban("DE", "000000000000000002");
const DATE = addDaysIso(todayIso(), 3);
const REASON = "returned by the bank";

class MemoryStore implements FileStore {
  files = new Map<string, Buffer>();
  async put(content: Buffer) {
    const key = crypto.randomUUID();
    this.files.set(key, content);
    return key;
  }
  async get(key: string) {
    const f = this.files.get(key);
    if (!f) throw new Error("missing");
    return f;
  }
  async delete(key: string) {
    this.files.delete(key);
  }
}

beforeEach(async () => {
  await truncateAll();
  process.env.PAYMENT_DEBTOR_NAME = "Hex Probe Buyer";
  process.env.PAYMENT_DEBTOR_IBAN = DEBTOR_IBAN;
  setPaymentFileStoreForTesting(new MemoryStore());
});
afterAll(() => pool.end());

async function setup() {
  const o = await seedOrg();
  const [admin] = await db.insert(users).values({ name: "Ada", email: `ada-${crypto.randomUUID()}@hex.test`, role: "ADMIN" }).returning();
  await db.insert(supplierBankDetails).values({ supplierId: o.supplier.id, iban: IBAN, changedByUserId: o.finance.id, confirmedByUserId: admin.id, confirmedAt: new Date() });
  return { ...o, admin };
}
type Org = Awaited<ReturnType<typeof setup>>;

let seq = 0;
async function invoice(o: Org, net = 10_000) {
  const [inv] = await db
    .insert(invoices)
    .values({ supplierId: o.supplier.id, currency: "EUR", number: `REL-${++seq}`, status: "APPROVED", statedTaxMinor: 0, dueDate: addDaysIso(todayIso(), 10) })
    .returning();
  await db.insert(invoiceLines).values({ invoiceId: inv.id, quantity: 1, unitPriceMinor: net });
  return inv;
}

/** A file of `n` invoices, with its item rows. */
async function exported(o: Org, n = 2) {
  const invs = [];
  for (let i = 0; i < n; i++) invs.push(await invoice(o));
  const file = await createPaymentFile({ invoiceIds: invs.map((i) => i.id), executionDate: DATE }, o.finance.id);
  const items = await db.select().from(paymentFileItems).where(eq(paymentFileItems.paymentFileId, file.id));
  const itemOf = (invoiceId: string) => items.find((i) => i.invoiceId === invoiceId)!;
  return { file, invs, itemOf };
}
async function sentFile(o: Org, n = 2) {
  const e = await exported(o, n);
  await markPaymentFileSent(e.file.id, o.finance.id);
  return e;
}

async function refused(p: Promise<unknown>) {
  const err = await p.then(() => null, (e: unknown) => e);
  expect(err).toBeInstanceOf(DomainError);
  return err as DomainError;
}
const fileRow = async (id: string) => (await db.select().from(paymentFiles).where(eq(paymentFiles.id, id)))[0];
const invRow = async (id: string) => (await db.select().from(invoices).where(eq(invoices.id, id)))[0];
const itemRow = async (id: string) => (await db.select().from(paymentFileItems).where(eq(paymentFileItems.id, id)))[0];
const auditOf = async (action: string) => (await db.select().from(auditEvents)).filter((a) => a.action === action);

describe("mark as sent", () => {
  it("FINANCE marks a live file as sent", async () => {
    const o = await setup();
    const { file } = await exported(o);
    await markPaymentFileSent(file.id, o.finance.id);
    const row = await fileRow(file.id);
    expect(row.sentAt).toBeInstanceOf(Date);
    expect(row.sentByUserId).toBe(o.finance.id);
    const [event] = await auditOf("PAYMENT_FILE_SENT");
    expect(event.entityId).toBe(file.id);
    expect(event.payload).toEqual({ from: "LIVE", to: "SENT" });
  });

  it("a file marked as sent cannot be cancelled", async () => {
    const o = await setup();
    const { file, invs } = await sentFile(o);
    const err = await refused(cancelPaymentFile(file.id, o.finance.id));
    expect(err.code).toBe("INVALID_STATE");
    expect(err.message).toBe("This file is marked as sent to the bank. Release its invoices one by one");
    expect((await fileRow(file.id)).cancelledAt).toBeNull();
    expect((await invRow(invs[0].id)).paymentStatus).toBe("SCHEDULED");
  });

  it("the database refuses a sent mark on a cancelled file", async () => {
    const o = await setup();
    const { file } = await exported(o);
    await cancelPaymentFile(file.id, o.finance.id);
    const code = await db.update(paymentFiles).set({ sentAt: new Date(), sentByUserId: o.finance.id }).where(eq(paymentFiles.id, file.id)).then(() => null, (e: unknown) => pgErrorCode(e));
    expect(code).toBe("23514");
  });

  it("a cancelled file cannot be marked as sent", async () => {
    const o = await setup();
    const { file } = await exported(o);
    await cancelPaymentFile(file.id, o.finance.id);
    expect((await refused(markPaymentFileSent(file.id, o.finance.id))).code).toBe("INVALID_STATE");
    expect((await fileRow(file.id)).sentAt).toBeNull();
  });

  it("a file cannot be marked twice", async () => {
    const o = await setup();
    const { file } = await sentFile(o);
    const first = (await fileRow(file.id)).sentAt;
    expect((await refused(markPaymentFileSent(file.id, o.admin.id))).code).toBe("INVALID_STATE");
    expect((await fileRow(file.id)).sentAt).toEqual(first);
    expect(await auditOf("PAYMENT_FILE_SENT")).toHaveLength(1);
  });

  it("an unknown file is NOT_FOUND", async () => {
    const o = await setup();
    expect((await refused(markPaymentFileSent(crypto.randomUUID(), o.finance.id))).code).toBe("NOT_FOUND");
  });

  it("an unmarked file keeps today's cancel", async () => {
    const o = await setup();
    const { file, invs } = await exported(o);
    await cancelPaymentFile(file.id, o.finance.id);
    expect((await fileRow(file.id)).cancelledAt).toBeInstanceOf(Date);
    expect((await invRow(invs[0].id)).paymentStatus).toBe("UNPAID");
  });
});

describe("release of one invoice", () => {
  it("FINANCE releases one invoice from a sent file with a reason and it is UNPAID again", async () => {
    const o = await setup();
    const { file, invs, itemOf } = await sentFile(o);
    await releasePaymentFileItem(file.id, itemOf(invs[0].id).id, { reason: `  ${REASON}  ` }, o.finance.id);
    expect((await invRow(invs[0].id)).paymentStatus).toBe("UNPAID");
    const [release] = await auditOf("PAYMENT_FILE_ITEM_RELEASED");
    expect(release.entityId).toBe(file.id);
    expect(release.payload).toEqual({ itemId: itemOf(invs[0].id).id, invoiceId: invs[0].id, reason: REASON, from: "LIVE", to: "RELEASED" });
    const [released] = await auditOf("PAYMENT_RELEASED");
    expect(released.entityId).toBe(invs[0].id);
    expect(released.payload).toEqual({ from: "SCHEDULED", to: "UNPAID", paymentFileId: file.id });
  });

  it("a release keeps the item row with who, when and why", async () => {
    const o = await setup();
    const { file, invs, itemOf } = await sentFile(o);
    await releasePaymentFileItem(file.id, itemOf(invs[0].id).id, { reason: REASON }, o.admin.id);
    const row = await itemRow(itemOf(invs[0].id).id);
    expect(row.releasedAt).toBeInstanceOf(Date);
    expect(row.releasedByUserId).toBe(o.admin.id);
    expect(row.releaseReason).toBe(REASON);
  });

  it("a release leaves the stored bytes and the hash unchanged", async () => {
    const o = await setup();
    const { file, invs, itemOf } = await sentFile(o);
    const before = await fileRow(file.id);
    const bytes = await getPaymentFileContent(file.id, o.finance.id);
    await releasePaymentFileItem(file.id, itemOf(invs[0].id).id, { reason: REASON }, o.finance.id);
    const after = await fileRow(file.id);
    expect(after.sha256).toBe(before.sha256);
    expect(after.itemCount).toBe(before.itemCount);
    expect(after.totalMinor).toBe(before.totalMinor);
    expect(after.storageKey).toBe(before.storageKey);
    expect((await getPaymentFileContent(file.id, o.finance.id)).equals(bytes)).toBe(true);
  });

  it("a released invoice can go into a new file", async () => {
    const o = await setup();
    const { file, invs, itemOf } = await sentFile(o);
    await releasePaymentFileItem(file.id, itemOf(invs[0].id).id, { reason: REASON }, o.finance.id);
    const next = await createPaymentFile({ invoiceIds: [invs[0].id], executionDate: DATE }, o.finance.id);
    expect(next.id).not.toBe(file.id);
    expect((await invRow(invs[0].id)).paymentStatus).toBe("SCHEDULED");
    expect((await itemRow(itemOf(invs[0].id).id)).releasedAt).not.toBeNull();
  });

  it("the other invoices of the file stay SCHEDULED", async () => {
    const o = await setup();
    const { file, invs, itemOf } = await sentFile(o, 3);
    await releasePaymentFileItem(file.id, itemOf(invs[0].id).id, { reason: REASON }, o.finance.id);
    expect((await invRow(invs[1].id)).paymentStatus).toBe("SCHEDULED");
    expect((await invRow(invs[2].id)).paymentStatus).toBe("SCHEDULED");
    expect((await itemRow(itemOf(invs[1].id).id)).releasedAt).toBeNull();
  });

  it("a release from a file that is not marked as sent is refused", async () => {
    const o = await setup();
    const { file, invs, itemOf } = await exported(o);
    const err = await refused(releasePaymentFileItem(file.id, itemOf(invs[0].id).id, { reason: REASON }, o.finance.id));
    expect(err.code).toBe("INVALID_STATE");
    expect(err.message).toBe("Cancel the file instead; a single invoice is released only from a file marked as sent");
    expect((await invRow(invs[0].id)).paymentStatus).toBe("SCHEDULED");
  });

  it("a release from a cancelled file is refused", async () => {
    const o = await setup();
    const { file, invs, itemOf } = await exported(o);
    await cancelPaymentFile(file.id, o.finance.id);
    expect((await refused(releasePaymentFileItem(file.id, itemOf(invs[0].id).id, { reason: REASON }, o.finance.id))).code).toBe("INVALID_STATE");
  });

  it("a release of a paid invoice is refused until the payment is undone", async () => {
    const o = await setup();
    const { file, invs, itemOf } = await sentFile(o);
    const item = itemOf(invs[0].id).id;
    await recordInvoicePayment(invs[0].id, todayIso(), o.finance.id);
    const err = await refused(releasePaymentFileItem(file.id, item, { reason: REASON }, o.finance.id));
    expect(err.code).toBe("INVALID_STATE");
    expect(err.message).toBe("The invoice is paid. Undo the payment first");
    expect((await itemRow(item)).releasedAt).toBeNull();
    await revertInvoicePayment(invs[0].id, o.finance.id);
    await releasePaymentFileItem(file.id, item, { reason: REASON }, o.finance.id);
    expect((await invRow(invs[0].id)).paymentStatus).toBe("UNPAID");
  });

  it("an item cannot be released twice", async () => {
    const o = await setup();
    const { file, invs, itemOf } = await sentFile(o);
    const item = itemOf(invs[0].id).id;
    await releasePaymentFileItem(file.id, item, { reason: REASON }, o.finance.id);
    expect((await refused(releasePaymentFileItem(file.id, item, { reason: "again" }, o.finance.id))).code).toBe("INVALID_STATE");
    expect((await itemRow(item)).releaseReason).toBe(REASON);
    expect(await auditOf("PAYMENT_FILE_ITEM_RELEASED")).toHaveLength(1);
  });

  it("an item of another file is NOT_FOUND under this file id", async () => {
    const o = await setup();
    const a = await sentFile(o, 1);
    const b = await sentFile(o, 1);
    const err = await refused(releasePaymentFileItem(b.file.id, a.itemOf(a.invs[0].id).id, { reason: REASON }, o.finance.id));
    expect(err.code).toBe("NOT_FOUND");
    expect((await refused(releasePaymentFileItem(b.file.id, crypto.randomUUID(), { reason: REASON }, o.finance.id))).message).toBe(err.message);
    expect((await refused(releasePaymentFileItem(crypto.randomUUID(), crypto.randomUUID(), { reason: REASON }, o.finance.id))).code).toBe("NOT_FOUND");
    expect((await invRow(a.invs[0].id)).paymentStatus).toBe("SCHEDULED");
  });

  it("the reason is trimmed and must hold 1 to 500 characters", async () => {
    const o = await setup();
    const { file, invs, itemOf } = await sentFile(o);
    const item = itemOf(invs[0].id).id;
    for (const reason of ["", "   ", "x".repeat(501), undefined as unknown as string, 5 as unknown as string]) {
      expect((await refused(releasePaymentFileItem(file.id, item, { reason }, o.finance.id))).code).toBe("VALIDATION");
    }
    expect((await invRow(invs[0].id)).paymentStatus).toBe("SCHEDULED");
    await releasePaymentFileItem(file.id, item, { reason: "x".repeat(500) }, o.finance.id);
    expect((await itemRow(item)).releaseReason).toHaveLength(500);
  });

  it("a file whose last live item is released stays marked as sent and can be downloaded", async () => {
    const o = await setup();
    const { file, invs, itemOf } = await sentFile(o, 2);
    for (const inv of invs) await releasePaymentFileItem(file.id, itemOf(inv.id).id, { reason: REASON }, o.finance.id);
    const row = await fileRow(file.id);
    expect(row.sentAt).not.toBeNull();
    expect(row.cancelledAt).toBeNull();
    const read = await getPaymentFile(file.id, o.finance.id);
    expect(read.liveItemCount).toBe(0);
    expect((await getPaymentFileContent(file.id, o.finance.id)).length).toBe(row.sizeBytes);
    expect((await refused(cancelPaymentFile(file.id, o.finance.id))).code).toBe("INVALID_STATE");
  });

  it("undo of a payment after a release gives UNPAID", async () => {
    const o = await setup();
    const { file, invs, itemOf } = await sentFile(o);
    await releasePaymentFileItem(file.id, itemOf(invs[0].id).id, { reason: REASON }, o.finance.id);
    await recordInvoicePayment(invs[0].id, todayIso(), o.finance.id);
    await revertInvoicePayment(invs[0].id, o.finance.id);
    expect((await invRow(invs[0].id)).paymentStatus).toBe("UNPAID");
  });
});

describe("reads", () => {
  it("get and list show the sent mark, the live count and the release facts", async () => {
    const o = await setup();
    const { file, invs, itemOf } = await sentFile(o);
    await releasePaymentFileItem(file.id, itemOf(invs[0].id).id, { reason: REASON }, o.finance.id);
    const read = await getPaymentFile(file.id, o.finance.id);
    expect(read.sentAt).toBeInstanceOf(Date);
    expect(read.sentByUserId).toBe(o.finance.id);
    expect(read.liveItemCount).toBe(1);
    const released = read.items.find((i) => i.id === itemOf(invs[0].id).id)!;
    expect(released.releasedByUserId).toBe(o.finance.id);
    expect(released.releaseReason).toBe(REASON);
    expect(released.releasedAt).toBeInstanceOf(Date);
    const [listedFile] = await listPaymentFiles({ limit: 10, offset: 0 }, o.finance.id);
    expect(listedFile.sentAt).toBeInstanceOf(Date);
    expect(listedFile.liveItemCount).toBe(1);
  });
});

describe("access", () => {
  it("a REQUESTER or MANAGER cannot mark, release or read items", async () => {
    const o = await setup();
    const { file, invs, itemOf } = await sentFile(o);
    for (const u of [o.requester.id, o.manager.id]) {
      for (const call of [() => markPaymentFileSent(file.id, u), () => releasePaymentFileItem(file.id, itemOf(invs[0].id).id, { reason: REASON }, u), () => getPaymentFile(file.id, u)]) {
        expect((await refused(call())).code).toBe("FORBIDDEN");
      }
    }
    expect((await itemRow(itemOf(invs[0].id).id)).releasedAt).toBeNull();
  });

  it("every API token is refused on sent and release, legacy:full included", async () => {
    const o = await setup();
    const { file, invs, itemOf } = await exported(o);
    const token = { id: crypto.randomUUID(), kind: "user", label: null };
    for (const call of [() => markPaymentFileSent(file.id, o.finance.id), () => releasePaymentFileItem(file.id, itemOf(invs[0].id).id, { reason: REASON }, o.finance.id)]) {
      expect((await refused(runWithToken(token, call as () => Promise<unknown>))).code).toBe("FORBIDDEN");
    }
    expect((await fileRow(file.id)).sentAt).toBeNull();
  });
});

describe("races", () => {
  it("release and record payment started together end in one of two consistent states", async () => {
    const o = await setup();
    for (let round = 0; round < 20; round++) {
      const { file, invs, itemOf } = await sentFile(o, 1);
      const item = itemOf(invs[0].id).id;
      const [rel, pay] = await Promise.allSettled([releasePaymentFileItem(file.id, item, { reason: REASON }, o.finance.id), recordInvoicePayment(invs[0].id, todayIso(), o.finance.id)]);
      const inv = await invRow(invs[0].id);
      const row = await itemRow(item);
      expect(pay.status).toBe("fulfilled");
      expect(inv.paymentStatus).toBe("PAID");
      if (rel.status === "rejected") expect(row.releasedAt).toBeNull();
      else expect(row.releasedAt).not.toBeNull();
    }
  });

  it("two releases of one item started together: exactly one wins", async () => {
    const o = await setup();
    const { file, invs, itemOf } = await sentFile(o, 1);
    const item = itemOf(invs[0].id).id;
    const results = await Promise.allSettled([releasePaymentFileItem(file.id, item, { reason: "one" }, o.finance.id), releasePaymentFileItem(file.id, item, { reason: "two" }, o.admin.id)]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(await auditOf("PAYMENT_FILE_ITEM_RELEASED")).toHaveLength(1);
    expect((await invRow(invs[0].id)).paymentStatus).toBe("UNPAID");
  });
});

describe("no IBAN leaks", () => {
  it("release and audit rows carry no IBAN beyond the last four characters", async () => {
    const o = await setup();
    const { file, invs, itemOf } = await sentFile(o);
    const errors = [await refused(releasePaymentFileItem(file.id, crypto.randomUUID(), { reason: REASON }, o.finance.id)), await refused(markPaymentFileSent(file.id, o.finance.id))];
    await releasePaymentFileItem(file.id, itemOf(invs[0].id).id, { reason: REASON }, o.finance.id);
    const text = JSON.stringify([await db.select().from(auditEvents), await getPaymentFile(file.id, o.finance.id), errors.map((e) => [e.message, e.details])]);
    expect(text).not.toContain(IBAN);
    expect(text).not.toContain(DEBTOR_IBAN);
    expect(text).not.toMatch(/[A-Z]{2}[0-9]{2}[A-Z0-9]{11,30}/);
    expect(text).toContain(IBAN.slice(-4));
  });
});

describe("the domain predicates", () => {
  it("cancel, sent and release go through the domain predicates", async () => {
    for (const spy of [paymentFileDomain.mayCancel, paymentFileDomain.mayMarkSent, paymentFileDomain.mayRelease]) vi.mocked(spy).mockClear();
    const o = await setup();
    const a = await exported(o, 1);
    await cancelPaymentFile(a.file.id, o.finance.id);
    expect(paymentFileDomain.mayCancel).toHaveBeenCalled();
    const b = await exported(o, 1);
    await markPaymentFileSent(b.file.id, o.finance.id);
    expect(paymentFileDomain.mayMarkSent).toHaveBeenCalled();
    await releasePaymentFileItem(b.file.id, b.itemOf(b.invs[0].id).id, { reason: REASON }, o.finance.id);
    expect(paymentFileDomain.mayRelease).toHaveBeenCalled();
  });
});

const waiting = async () =>
  (
    await db.execute(sql`
      SELECT count(*)::int AS n FROM pg_locks l JOIN pg_stat_activity a ON a.pid = l.pid
      WHERE NOT l.granted AND a.datname = current_database()`)
  ).rows[0].n as number;

describe("a release the file state refuses", () => {
  it("is refused while another session holds the invoice row", async () => {
    const o = await setup();
    const { file, invs, itemOf } = await exported(o, 1);
    const holder = new pg.Client({ connectionString: process.env.DATABASE_URL });
    await holder.connect();
    try {
      await holder.query("BEGIN");
      await holder.query("SELECT id FROM invoices WHERE id = $1 FOR UPDATE", [invs[0].id]);
      let done = false;
      const release = refused(releasePaymentFileItem(file.id, itemOf(invs[0].id).id, { reason: REASON }, o.finance.id)).finally(() => (done = true));
      while (!done && (await waiting()) < 1);
      const settledUnderTheLock = done;
      await holder.query("ROLLBACK");
      expect(await release).toMatchObject({ details: { rule: "PAYMENT_FILE_NOT_SENT" } });
      expect(settledUnderTheLock).toBe(true);
    } finally {
      await holder.end();
    }
  });
});
