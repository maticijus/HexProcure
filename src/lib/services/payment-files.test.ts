import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import { db, pool } from "@/lib/db";
import { auditEvents, invoiceLines, invoices, paymentFileItems, paymentFiles, supplierBankDetails, suppliers, users } from "@/lib/db/schema";
import { seedOrg, truncateAll } from "@/lib/testing/seed";
import { testIban } from "@/lib/testing/iban";
import { loadOpenInvoices } from "./payables";
import { validatePain001 } from "@/lib/payments/xsd-check";
import { runWithToken } from "@/lib/services/actor-context";
import { DomainError } from "@/lib/services/p2p";
import { recordInvoicePayment } from "@/lib/services/p2p";
import type { FileStore } from "@/lib/storage/file-store";
import { todayIso } from "@/lib/timezone";
import { addDaysIso } from "@/domain/dates";
import {
  cancelPaymentFile,
  createPaymentFile,
  getPaymentFile,
  getPaymentFileContent,
  listExportableInvoices,
  listPaymentFileItems,
  listPaymentFiles,
  setPaymentFileStoreForTesting,
} from "./payment-files";

vi.mock("./payables", async (orig) => {
  const m = await orig<typeof import("./payables")>();
  return { ...m, loadOpenInvoices: vi.fn(m.loadOpenInvoices) };
});

const IBAN = testIban("DE", "000000000000000001");
const DEBTOR_IBAN = testIban("DE", "000000000000000002");
const DATE = addDaysIso(todayIso(), 3);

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

let store: MemoryStore;
beforeEach(async () => {
  await truncateAll();
  vi.restoreAllMocks();
  process.env.PAYMENT_DEBTOR_NAME = "Hex Probe Buyer";
  process.env.PAYMENT_DEBTOR_IBAN = DEBTOR_IBAN;
  store = new MemoryStore();
  setPaymentFileStoreForTesting(store);
});
afterAll(() => pool.end());

async function setup() {
  const s = await seedOrg();
  const [admin] = await db.insert(users).values({ name: "Ada", email: `ada-${crypto.randomUUID()}@hex.test`, role: "ADMIN" }).returning();
  return { ...s, admin };
}
type Org = Awaited<ReturnType<typeof setup>>;

async function bank(o: Org, supplierId = o.supplier.id, confirmed = true, iban = IBAN) {
  await db.insert(supplierBankDetails).values({
    supplierId,
    iban,
    changedByUserId: o.finance.id,
    confirmedByUserId: confirmed ? o.admin.id : null,
    confirmedAt: confirmed ? new Date() : null,
  });
}

async function invoice(
  o: Org,
  number: string,
  v: { net?: number; supplierId?: string; currency?: string; status?: "PENDING" | "APPROVED"; kind?: "INVOICE" | "CREDIT_NOTE"; payment?: "UNPAID" | "PAID" | "SCHEDULED"; tax?: number | null; credit?: number; qty?: number; credited?: string } = {},
) {
  const supplierId = v.supplierId ?? o.supplier.id;
  const [inv] = await db
    .insert(invoices)
    .values({
      supplierId,
      currency: v.currency ?? "EUR",
      number,
      status: v.status ?? "APPROVED",
      kind: v.kind ?? "INVOICE",
      creditedInvoiceId: v.credited ?? null,
      paymentStatus: v.payment ?? "UNPAID",
      paidOn: v.payment === "PAID" ? todayIso() : null,
      statedTaxMinor: v.tax === undefined ? 0 : v.tax,
      dueDate: addDaysIso(todayIso(), 10),
    })
    .returning();
  await db.insert(invoiceLines).values({ invoiceId: inv.id, quantity: v.qty ?? 1, unitPriceMinor: v.net ?? 10_000 });
  if (v.credit) {
    const [cn] = await db.insert(invoices).values({ supplierId, currency: v.currency ?? "EUR", number: `${number}-CN`, kind: "CREDIT_NOTE", creditedInvoiceId: inv.id, status: "APPROVED", statedTaxMinor: 0 }).returning();
    await db.insert(invoiceLines).values({ invoiceId: cn.id, quantity: 1, unitPriceMinor: v.credit });
  }
  return inv;
}

async function ready(o: Org, number = "INV-1", net = 10_000) {
  await bank(o);
  return invoice(o, number, { net });
}

const rulesOf = (e: unknown) => ((e as DomainError).details as { problems: { invoiceId: string; rule: string }[] }).problems.map((p) => p.rule).sort();
async function refused(p: Promise<unknown>) {
  const err = await p.then(() => null, (e: unknown) => e);
  expect(err).toBeInstanceOf(DomainError);
  return err as DomainError;
}
const counts = async () => ({ files: (await db.select().from(paymentFiles)).length, items: (await db.select().from(paymentFileItems)).length, stored: store.files.size });

describe("createPaymentFile", () => {
  it("an export writes one file, one item per invoice and sets the invoices to SCHEDULED", async () => {
    const o = await setup();
    await bank(o);
    const a = await invoice(o, "A-1", { net: 10_000 });
    const b = await invoice(o, "B-1", { net: 2_550 });
    const out = await createPaymentFile({ invoiceIds: [a.id, b.id], executionDate: DATE }, o.finance.id);
    expect(out).toMatchObject({ executionDate: DATE, currency: "EUR", itemCount: 2, totalMinor: 12_550 });
    expect(out.items).toHaveLength(2);
    expect(out.items.every((i) => i.ibanLast4 === IBAN.slice(-4))).toBe(true);
    expect(await counts()).toEqual({ files: 1, items: 2, stored: 1 });
    for (const inv of [a, b]) expect((await db.select().from(invoices).where(eq(invoices.id, inv.id)))[0].paymentStatus).toBe("SCHEDULED");
    const [f] = await db.select().from(paymentFiles);
    const bytes = store.files.get(f.storageKey)!;
    expect(f.sha256).toBe(createHash("sha256").update(bytes).digest("hex"));
    expect(f.sizeBytes).toBe(bytes.length);
    const audits = await db.select().from(auditEvents);
    expect(audits.filter((e) => e.action === "PAYMENT_FILE_EXPORTED")).toHaveLength(1);
    expect(audits.filter((e) => e.action === "PAYMENT_SCHEDULED")).toHaveLength(2);
  });

  it("an exported file validates against the ISO 20022 pain.001.001.09 schema", async () => {
    const o = await setup();
    const inv = await ready(o);
    const out = await createPaymentFile({ invoiceIds: [inv.id], executionDate: DATE }, o.admin.id);
    const xml = (await getPaymentFileContent(out.id, o.admin.id)).toString("utf8");
    expect(xml.startsWith("<?xml")).toBe(true);
    expect(validatePain001(xml).valid).toBe(true);
  });

  it("the amount in the file is the open amount, with approved credit notes taken off", async () => {
    const o = await setup();
    await bank(o);
    const inv = await invoice(o, "C-1", { net: 10_000, credit: 2_500 });
    const out = await createPaymentFile({ invoiceIds: [inv.id], executionDate: DATE }, o.finance.id);
    expect(out.totalMinor).toBe(7_500);
    expect(out.items[0].amountMinor).toBe(7_500);
    const xml = (await getPaymentFileContent(out.id, o.finance.id)).toString("utf8");
    expect(xml).toContain("75.00");
    expect(xml).not.toContain("100.00");
  });

  it("two exports started together put an invoice in exactly one file", async () => {
    const o = await setup();
    const inv = await ready(o);
    const results = await Promise.allSettled([
      createPaymentFile({ invoiceIds: [inv.id], executionDate: DATE }, o.finance.id),
      createPaymentFile({ invoiceIds: [inv.id], executionDate: DATE }, o.admin.id),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((r) => r.status === "rejected")).toHaveLength(1);
    expect(await db.select().from(paymentFileItems)).toHaveLength(1);
  });

  it("the loser of two exports leaves no file in the store", async () => {
    const o = await setup();
    const inv = await ready(o);
    await Promise.allSettled([
      createPaymentFile({ invoiceIds: [inv.id], executionDate: DATE }, o.finance.id),
      createPaymentFile({ invoiceIds: [inv.id], executionDate: DATE }, o.admin.id),
    ]);
    expect(await counts()).toEqual({ files: 1, items: 1, stored: 1 });
  });

  it("a second export of a scheduled invoice is refused", async () => {
    const o = await setup();
    const inv = await ready(o);
    await createPaymentFile({ invoiceIds: [inv.id], executionDate: DATE }, o.finance.id);
    const err = await refused(createPaymentFile({ invoiceIds: [inv.id], executionDate: DATE }, o.finance.id));
    expect(err.code).toBe("INVALID_STATE");
    expect(rulesOf(err)).toEqual(["INVOICE_ALREADY_SCHEDULED"]);
    expect(await counts()).toEqual({ files: 1, items: 1, stored: 1 });
  });

  it("an export lists every problem and writes nothing", async () => {
    const o = await setup();
    const good = await ready(o);
    const [other] = await db.insert(suppliers).values({ name: "NoBank" }).returning();
    const noBank = await invoice(o, "N-1", { supplierId: other.id });
    const usd = await invoice(o, "U-1", { currency: "USD" });
    const err = await refused(createPaymentFile({ invoiceIds: [good.id, noBank.id, usd.id], executionDate: DATE }, o.finance.id));
    expect(err.code).toBe("INVALID_STATE");
    expect(rulesOf(err)).toEqual(["BANK_DETAILS_MISSING", "CURRENCY_NOT_EUR"]);
    expect(await counts()).toEqual({ files: 0, items: 0, stored: 0 });
    expect((await db.select().from(invoices).where(eq(invoices.id, good.id)))[0].paymentStatus).toBe("UNPAID");
    expect((await db.select().from(auditEvents)).filter((e) => e.action.startsWith("PAYMENT_"))).toHaveLength(0);
  });

  it("an invoice that is not APPROVED, is paid, or is a credit note is refused by rule", async () => {
    const o = await setup();
    await bank(o);
    const pending = await invoice(o, "P-1", { status: "PENDING" });
    const paid = await invoice(o, "P-2", { payment: "PAID" });
    const cn = await invoice(o, "P-3", { kind: "CREDIT_NOTE", credited: paid.id });
    const missing = crypto.randomUUID();
    const err = await refused(createPaymentFile({ invoiceIds: [pending.id, paid.id, cn.id, missing], executionDate: DATE }, o.finance.id));
    expect(rulesOf(err)).toEqual(["INVOICE_ALREADY_PAID", "INVOICE_NOT_APPROVED", "INVOICE_NOT_FOUND", "NOT_AN_INVOICE"]);
    const only = await refused(createPaymentFile({ invoiceIds: [missing], executionDate: DATE }, o.finance.id));
    expect(only.code).toBe("NOT_FOUND");
  });

  it("a refusal of the lock and a refusal of the checks are listed together", async () => {
    const o = await setup();
    const [other] = await db.insert(suppliers).values({ name: "NoBank" }).returning();
    const paid = await invoice(o, "M-1", { payment: "PAID" });
    const noBank = await invoice(o, "M-2", { supplierId: other.id });
    const err = await refused(createPaymentFile({ invoiceIds: [paid.id, noBank.id], executionDate: DATE }, o.finance.id));
    expect(rulesOf(err)).toEqual(["BANK_DETAILS_MISSING", "INVOICE_ALREADY_PAID"]);
    expect(await counts()).toEqual({ files: 0, items: 0, stored: 0 });
  });

  it("a currency other than EUR is refused", async () => {
    const o = await setup();
    await bank(o);
    const usd = await invoice(o, "U-1", { currency: "USD" });
    expect(rulesOf(await refused(createPaymentFile({ invoiceIds: [usd.id], executionDate: DATE }, o.finance.id)))).toEqual(["CURRENCY_NOT_EUR"]);
  });

  it("a supplier without bank details, with unconfirmed bank details or archived is refused", async () => {
    const o = await setup();
    const mk = async (name: string) => (await db.insert(suppliers).values({ name }).returning())[0];
    const none = await mk("None");
    const unconfirmed = await mk("Unconfirmed");
    const archived = await mk("Archived");
    await bank(o, unconfirmed.id, false);
    await bank(o, archived.id, true);
    await db.update(suppliers).set({ archivedAt: new Date() }).where(eq(suppliers.id, archived.id));
    const ids = [(await invoice(o, "S-1", { supplierId: none.id })).id, (await invoice(o, "S-2", { supplierId: unconfirmed.id })).id, (await invoice(o, "S-3", { supplierId: archived.id })).id];
    expect(rulesOf(await refused(createPaymentFile({ invoiceIds: ids, executionDate: DATE }, o.finance.id)))).toEqual(["BANK_DETAILS_MISSING", "BANK_DETAILS_UNCONFIRMED", "SUPPLIER_ARCHIVED"]);
  });

  it("an invoice with unknown tax or nothing left to pay is refused", async () => {
    const o = await setup();
    await bank(o);
    const unknown = await invoice(o, "T-1", { tax: null });
    const nothing = await invoice(o, "T-2", { net: 1_000, credit: 1_000 });
    expect(rulesOf(await refused(createPaymentFile({ invoiceIds: [unknown.id, nothing.id], executionDate: DATE }, o.finance.id)))).toEqual(["AMOUNT_UNKNOWN", "NOTHING_TO_PAY"]);
  });

  it("an amount above the file limit and a name with no allowed character are refused", async () => {
    const o = await setup();
    await bank(o);
    const big = await invoice(o, "B-1", { net: 1_000_000_000, qty: 100 });
    expect(rulesOf(await refused(createPaymentFile({ invoiceIds: [big.id], executionDate: DATE }, o.finance.id)))).toEqual(["AMOUNT_OUT_OF_RANGE"]);
    const [odd] = await db.insert(suppliers).values({ name: "日本語" }).returning();
    await bank(o, odd.id);
    const o2 = await invoice(o, "B-2", { supplierId: odd.id });
    expect(rulesOf(await refused(createPaymentFile({ invoiceIds: [o2.id], executionDate: DATE }, o.finance.id)))).toEqual(["CREDITOR_NAME_EMPTY"]);
  });

  it("a stored IBAN that fails the checksum is refused", async () => {
    const o = await setup();
    await bank(o, o.supplier.id, true, "DE00000000000000000001");
    const inv = await invoice(o, "I-1");
    expect(rulesOf(await refused(createPaymentFile({ invoiceIds: [inv.id], executionDate: DATE }, o.finance.id)))).toEqual(["BANK_DETAILS_INVALID"]);
  });

  it("input is checked: count, uuid, duplicates and date", async () => {
    const o = await setup();
    const inv = await ready(o);
    const rule = async (input: unknown) => ((await refused(createPaymentFile(input as never, o.finance.id))).details as { rule: string }).rule;
    expect(await rule({ invoiceIds: [], executionDate: DATE })).toBe("NO_INVOICES");
    expect(await rule({ invoiceIds: Array.from({ length: 501 }, () => crypto.randomUUID()), executionDate: DATE })).toBe("TOO_MANY_INVOICES");
    expect(await rule({ invoiceIds: [inv.id, inv.id], executionDate: DATE })).toBe("DUPLICATE_INVOICE");
    expect(await rule({ invoiceIds: ["nope"], executionDate: DATE })).toBe("INVOICE_ID_INVALID");
    for (const d of [addDaysIso(todayIso(), -1), addDaysIso(todayIso(), 366), "2026-02-30", "x", 5]) {
      expect(await rule({ invoiceIds: [inv.id], executionDate: d })).toBe("EXECUTION_DATE_INVALID");
    }
    expect(await counts()).toEqual({ files: 0, items: 0, stored: 0 });
  });

  it("an export without the debtor variables is refused and names no value", async () => {
    const o = await setup();
    const inv = await ready(o);
    delete process.env.PAYMENT_DEBTOR_IBAN;
    const err = await refused(createPaymentFile({ invoiceIds: [inv.id], executionDate: DATE }, o.finance.id));
    expect(err.details).toEqual({ rule: "DEBTOR_NOT_CONFIGURED" });
    expect(err.message).not.toContain(DEBTOR_IBAN);
    expect(await counts()).toEqual({ files: 0, items: 0, stored: 0 });
  });

  it("a supplier name with markup, a control character and a character above U+00FF gives a valid file with one transaction", async () => {
    const o = await setup();
    const [odd] = await db.insert(suppliers).values({ name: "A<b>&\u0007 Ćo \u4e2d" }).returning();
    await bank(o, odd.id);
    const inv = await invoice(o, "X-1", { supplierId: odd.id });
    const out = await createPaymentFile({ invoiceIds: [inv.id], executionDate: DATE }, o.finance.id);
    const xml = (await getPaymentFileContent(out.id, o.finance.id)).toString("utf8");
    expect(validatePain001(xml).valid).toBe(true);
    expect(xml.match(/<CdtTrfTxInf>/g)).toHaveLength(1);
    expect(xml).not.toContain("<b>");
  });

  it("a failure after the file is stored deletes the stored file", async () => {
    const o = await setup();
    const inv = await ready(o);
    await db.insert(paymentFileItems).values({ id: crypto.randomUUID(), paymentFileId: (await db.insert(paymentFiles).values({ id: crypto.randomUUID(), createdByUserId: o.finance.id, executionDate: DATE, currency: "EUR", totalMinor: 1, itemCount: 1, storageKey: "k", sha256: "h", sizeBytes: 1 }).returning())[0].id, invoiceId: inv.id, amountMinor: 1, ibanLast4: "0001" });
    const err = await refused(createPaymentFile({ invoiceIds: [inv.id], executionDate: DATE }, o.finance.id));
    expect(rulesOf(err)).toEqual(["INVOICE_ALREADY_SCHEDULED"]);
    expect(store.files.size).toBe(0);
  });

  it("a stored file that cannot be deleted is logged with its key and the export error is kept", async () => {
    const o = await setup();
    const inv = await ready(o);
    await db.insert(paymentFileItems).values({ id: crypto.randomUUID(), paymentFileId: (await db.insert(paymentFiles).values({ id: crypto.randomUUID(), createdByUserId: o.finance.id, executionDate: DATE, currency: "EUR", totalMinor: 1, itemCount: 1, storageKey: "k", sha256: "h", sizeBytes: 1 }).returning())[0].id, invoiceId: inv.id, amountMinor: 1, ibanLast4: "0001" });
    store.delete = async () => {
      throw new Error("disk gone");
    };
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const err = await refused(createPaymentFile({ invoiceIds: [inv.id], executionDate: DATE }, o.finance.id));
    expect(rulesOf(err)).toEqual(["INVOICE_ALREADY_SCHEDULED"]);
    const [key] = [...store.files.keys()];
    expect(log).toHaveBeenCalledWith("[payment-files] stored file not deleted", key);
    expect(JSON.stringify(log.mock.calls)).not.toContain(IBAN.slice(-8));
  });

  it("an export fails when a locked invoice is not loaded", async () => {
    const o = await setup();
    const inv = await ready(o);
    vi.mocked(loadOpenInvoices).mockResolvedValueOnce({ items: [], truncated: false });
    await expect(createPaymentFile({ invoiceIds: [inv.id], executionDate: DATE }, o.finance.id)).rejects.toThrow("payment file: locked invoice not loaded");
    expect(await counts()).toEqual({ files: 0, items: 0, stored: 0 });
    expect((await db.select().from(invoices).where(eq(invoices.id, inv.id)))[0].paymentStatus).toBe("UNPAID");
  });
});

describe("access", () => {
  it("a REQUESTER or MANAGER session cannot export, list, download or cancel", async () => {
    const o = await setup();
    const inv = await ready(o);
    const out = await createPaymentFile({ invoiceIds: [inv.id], executionDate: DATE }, o.finance.id);
    for (const u of [o.requester.id, o.manager.id]) {
      for (const call of [
        () => createPaymentFile({ invoiceIds: [inv.id], executionDate: DATE }, u),
        () => listPaymentFiles({ limit: 10, offset: 0 }, u),
        () => getPaymentFile(out.id, u),
        () => getPaymentFileContent(out.id, u),
        () => cancelPaymentFile(out.id, u),
      ]) {
        expect((await refused(call())).code).toBe("FORBIDDEN");
      }
    }
  });

  it("every API token is refused, legacy:full included", async () => {
    const o = await setup();
    const inv = await ready(o);
    const out = await createPaymentFile({ invoiceIds: [inv.id], executionDate: DATE }, o.finance.id);
    const token = { id: crypto.randomUUID(), kind: "user", label: null };
    for (const call of [
      () => createPaymentFile({ invoiceIds: [inv.id], executionDate: DATE }, o.finance.id),
      () => listPaymentFiles({ limit: 10, offset: 0 }, o.finance.id),
      () => getPaymentFile(out.id, o.finance.id),
      () => getPaymentFileContent(out.id, o.finance.id),
      () => cancelPaymentFile(out.id, o.finance.id),
    ]) {
      expect((await refused(runWithToken(token, call as () => Promise<unknown>))).code).toBe("FORBIDDEN");
    }
  });
});

describe("download", () => {
  it("a download returns the stored bytes twice and audits each one", async () => {
    const o = await setup();
    const inv = await ready(o);
    const out = await createPaymentFile({ invoiceIds: [inv.id], executionDate: DATE }, o.finance.id);
    const [f] = await db.select().from(paymentFiles);
    const first = await getPaymentFileContent(out.id, o.finance.id);
    const second = await getPaymentFileContent(out.id, o.admin.id);
    expect(first.equals(store.files.get(f.storageKey)!)).toBe(true);
    expect(second.equals(first)).toBe(true);
    expect((await db.select().from(auditEvents)).filter((e) => e.action === "PAYMENT_FILE_DOWNLOADED")).toHaveLength(2);
  });

  it("a download whose stored bytes do not match the hash serves nothing", async () => {
    const o = await setup();
    const inv = await ready(o);
    const out = await createPaymentFile({ invoiceIds: [inv.id], executionDate: DATE }, o.finance.id);
    const [f] = await db.select().from(paymentFiles);
    store.files.set(f.storageKey, Buffer.from("tampered"));
    const err = await getPaymentFileContent(out.id, o.finance.id).then(() => null, (e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(DomainError);
    expect((await db.select().from(auditEvents)).filter((e) => e.action === "PAYMENT_FILE_DOWNLOADED")).toHaveLength(0);
  });

  it("list and get show the file and its items with invoice number and supplier name", async () => {
    const o = await setup();
    const inv = await ready(o, "L-1");
    const out = await createPaymentFile({ invoiceIds: [inv.id], executionDate: DATE }, o.finance.id);
    expect((await listPaymentFiles({ limit: 10, offset: 0 }, o.finance.id))[0]).toMatchObject({ id: out.id, itemCount: 1 });
    expect(await getPaymentFile(out.id, o.finance.id)).toMatchObject({ id: out.id, items: [{ invoiceNumber: "L-1", supplierName: "Acme GmbH" }] });
    expect((await refused(getPaymentFile(crypto.randomUUID(), o.finance.id))).code).toBe("NOT_FOUND");
  });
});

describe("cancel", () => {
  it("a cancelled file cannot be downloaded and its invoices are UNPAID again", async () => {
    const o = await setup();
    const inv = await ready(o);
    const out = await createPaymentFile({ invoiceIds: [inv.id], executionDate: DATE }, o.finance.id);
    await cancelPaymentFile(out.id, o.finance.id);
    await cancelPaymentFile(out.id, o.finance.id);
    const err = await refused(getPaymentFileContent(out.id, o.finance.id));
    expect(err).toMatchObject({ code: "INVALID_STATE", details: { rule: "PAYMENT_FILE_CANCELLED" } });
    expect((await db.select().from(invoices).where(eq(invoices.id, inv.id)))[0].paymentStatus).toBe("UNPAID");
    expect((await db.select().from(paymentFileItems))[0].releasedAt).not.toBeNull();
    expect(store.files.size).toBe(1);
    expect((await db.select().from(auditEvents)).filter((e) => e.action === "PAYMENT_FILE_CANCELLED")).toHaveLength(1);
    const again = await createPaymentFile({ invoiceIds: [inv.id], executionDate: DATE }, o.finance.id);
    expect(again.itemCount).toBe(1);
  });

  it("a file with a paid invoice cannot be cancelled", async () => {
    const o = await setup();
    const inv = await ready(o);
    const out = await createPaymentFile({ invoiceIds: [inv.id], executionDate: DATE }, o.finance.id);
    await recordInvoicePayment(inv.id, todayIso(), o.finance.id);
    const err = await refused(cancelPaymentFile(out.id, o.finance.id));
    expect(err.code).toBe("INVALID_STATE");
    expect(err.message).toContain("Undo the payment first");
    expect((await db.select().from(paymentFiles))[0].cancelledAt).toBeNull();
  });
});

describe("no IBAN leaks", () => {
  it("no IBAN reaches an error, an audit payload or a log line", async () => {
    const o = await setup();
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const info = vi.spyOn(console, "log").mockImplementation(() => {});
    const inv = await ready(o);
    const out = await createPaymentFile({ invoiceIds: [inv.id], executionDate: DATE }, o.finance.id);
    const err = await refused(createPaymentFile({ invoiceIds: [inv.id], executionDate: DATE }, o.finance.id));
    await getPaymentFileContent(out.id, o.finance.id);
    await cancelPaymentFile(out.id, o.finance.id);
    const text = JSON.stringify([err.message, err.details, await db.select().from(auditEvents), log.mock.calls, info.mock.calls, out]);
    expect(text).not.toContain(IBAN);
    expect(text).not.toContain(DEBTOR_IBAN);
  });
});

describe("listExportableInvoices", () => {
  it("lists the UNPAID open invoices with the bank status and the rules an export would refuse", async () => {
    const o = await setup();
    const ok = await ready(o, "E-1");
    const [other] = await db.insert(suppliers).values({ name: "NoBank" }).returning();
    const bad = await invoice(o, "E-2", { supplierId: other.id });
    await invoice(o, "E-3", { payment: "SCHEDULED" });
    await invoice(o, "E-4", { payment: "PAID" });
    const rows = await listExportableInvoices(o.finance.id);
    expect(rows.map((r) => r.number).sort()).toEqual(["E-1", "E-2"]);
    expect(rows.find((r) => r.id === ok.id)).toMatchObject({ bankStatus: "CONFIRMED", rules: [], openMinor: 10_000 });
    expect(rows.find((r) => r.id === bad.id)).toMatchObject({ bankStatus: "MISSING", rules: ["BANK_DETAILS_MISSING"] });
    expect(JSON.stringify(rows)).not.toContain(IBAN);
    expect((await refused(listExportableInvoices(o.requester.id))).code).toBe("FORBIDDEN");
    expect((await refused(runWithToken({ id: crypto.randomUUID(), kind: "user", label: null }, () => listExportableInvoices(o.finance.id)))).code).toBe("FORBIDDEN");
  });
});

describe("the payments page read", () => {
  it("the payments page loads the items of all listed files in one query", async () => {
    const o = await seedOrg();
    const [admin] = await db.insert(users).values({ name: "Ada", email: `ada-${crypto.randomUUID()}@hex.test`, role: "ADMIN" }).returning();
    await db.insert(supplierBankDetails).values({ supplierId: o.supplier.id, iban: IBAN, changedByUserId: o.finance.id, confirmedByUserId: admin.id, confirmedAt: new Date() });
    const fileIds: string[] = [];
    for (let n = 0; n < 3; n++) {
      const [inv] = await db.insert(invoices).values({ supplierId: o.supplier.id, currency: "EUR", number: `LI-${n}`, status: "APPROVED", statedTaxMinor: 0 }).returning();
      await db.insert(invoiceLines).values({ invoiceId: inv.id, quantity: 1, unitPriceMinor: 1_000 + n });
      fileIds.push((await createPaymentFile({ invoiceIds: [inv.id], executionDate: DATE }, o.finance.id)).id);
    }
    const seen: string[] = [];
    const orig = pool.connect.bind(pool) as unknown as () => Promise<{ query: (...a: unknown[]) => unknown }>;
    const wrapped = vi.spyOn(pool, "connect").mockImplementation((async () => {
      const client = await orig();
      const q = client.query.bind(client);
      client.query = (...a: unknown[]) => {
        const text = typeof a[0] === "string" ? a[0] : ((a[0] as { text?: string })?.text ?? "");
        if (/payment_file_items/.test(text)) seen.push(text);
        return q(...a);
      };
      return client;
    }) as never);
    const items = await listPaymentFileItems(fileIds, o.finance.id);
    wrapped.mockRestore();
    expect(seen).toHaveLength(1);
    expect(items.map((i) => i.paymentFileId).sort()).toEqual([...fileIds].sort());
    expect(items.map((i) => i.invoiceNumber).sort()).toEqual(["LI-0", "LI-1", "LI-2"]);
    expect(items[0].ibanLast4).toBe(IBAN.slice(-4));
    expect(JSON.stringify(items)).not.toContain(IBAN);
  });

  it("listPaymentFileItems refuses a REQUESTER and an empty list gives no rows", async () => {
    const o = await seedOrg();
    await expect(listPaymentFileItems([crypto.randomUUID()], o.requester.id)).rejects.toBeInstanceOf(DomainError);
    expect(await listPaymentFileItems([], o.finance.id)).toEqual([]);
  });
});
