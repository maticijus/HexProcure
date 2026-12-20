import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { db, pool } from "@/lib/db";
import { attachments } from "@/lib/db/schema";
import { seedReadFixture } from "@/lib/testing/read-fixture";
import { truncateAll } from "@/lib/testing/seed";
import { getInvoice } from "./reads";

beforeEach(truncateAll);
afterAll(() => pool.end());

const check = (failed: Record<string, unknown>[], rulesRun = 40) => ({
  v: 1, artefact: "1.3.17", syntax: "UBL", container: "XML", rulesRun, failed, structure: { foreignNamespaceElements: 0, unreadElements: 0 },
});

async function attach(f: Awaited<ReturnType<typeof seedReadFixture>>, einvoiceCheck: Record<string, unknown> | null, createdAt: Date, entityId = f.invoice.id) {
  await db.insert(attachments).values({
    entityType: "invoice", entityId, filename: "a.xml", mimeType: "application/xml", sizeBytes: 1, storageKey: `k-${crypto.randomUUID()}`,
    uploadedByUserId: f.finance.id, einvoiceCheck, createdAt,
  });
}

describe("getInvoice einvoiceCheck", () => {
  it("is null when no attachment holds a result", async () => {
    const f = await seedReadFixture();
    await attach(f, null, new Date());
    expect((await getInvoice(f.invoice.id)).einvoiceCheck).toBeNull();
  });

  it("is the result of the newest attachment that has one; ids the table lacks keep id and level and get no sentence", async () => {
    const f = await seedReadFixture();
    await attach(f, check([{ id: "OLD-1", level: "fatal", count: 1 }]), new Date("2026-01-01"));
    await attach(f, check([{ id: "BR-02", level: "fatal", count: 1 }, { id: "BR-CO-14", level: "warning", count: 2, lines: [1, 2] }], 77), new Date("2026-02-01"));
    await attach(f, null, new Date("2026-03-01"));
    const result = (await getInvoice(f.invoice.id)).einvoiceCheck!;
    expect(result).toMatchObject({ v: 1, rulesRun: 77, syntax: "UBL", container: "XML" });
    expect(result.failed.map((x) => x.id)).toEqual(["BR-02", "BR-CO-14"]);
    expect(result.failed[1]).toMatchObject({ level: "warning", count: 2, lines: [1, 2] });
    expect(result.source).toMatchObject({ filename: "a.xml", uploadedBy: f.finance.name });
    expect(new Date(result.source.uploadedAt).toISOString()).toBe("2026-02-01T00:00:00.000Z");
  });

  it("does not take the result of another invoice", async () => {
    const f = await seedReadFixture();
    await attach(f, check([]), new Date(), "00000000-0000-4000-8000-000000000001");
    expect((await getInvoice(f.invoice.id)).einvoiceCheck).toBeNull();
  });
});
