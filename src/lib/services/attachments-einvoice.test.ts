import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db, pool } from "@/lib/db";
import { attachments } from "@/lib/db/schema";
import { seedReadFixture } from "@/lib/testing/read-fixture";
import { truncateAll } from "@/lib/testing/seed";
import { uploadAttachment } from "./attachments";

beforeEach(truncateAll);
afterAll(() => pool.end());

const fixture = (...p: string[]) => readFileSync(path.join(__dirname, "../einvoice/__fixtures__", ...p));
const stored = async (id: string) => (await db.select().from(attachments).where(eq(attachments.id, id)))[0];

async function upload(entity: "invoice" | "requisition", content: Buffer, name = "a.xml", mimeType = "application/xml") {
  const f = await seedReadFixture();
  const row = await uploadAttachment({
    content,
    filename: name,
    mimeType,
    entityType: entity,
    entityId: entity === "invoice" ? f.invoice.id : f.req.id,
    actorUserId: f.finance.id,
  });
  return stored(row.id);
}

describe("uploadAttachment stores the file check", () => {
  it("an own XML fixture on an invoice stores a summary", async () => {
    const row = await upload("invoice", fixture("ubl-invoice.xml"));
    expect(row.einvoiceCheck).toMatchObject({ v: 1, artefact: "1.3.17", syntax: "UBL", container: "XML" });
  });

  it("a PDF with an attached invoice file stores a summary of the XML inside", async () => {
    const row = await upload("invoice", fixture("pdf", "cii-classic.pdf"), "a.pdf", "application/pdf");
    expect(row.einvoiceCheck).toMatchObject({ syntax: "CII", container: "PDF" });
  });

  it("an upload to a requisition stores null", async () => {
    expect((await upload("requisition", fixture("ubl-invoice.xml"))).einvoiceCheck).toBeNull();
  });

  it.each(["doctype.xml", "billion-laughs.xml", "external-entity-url.xml"])("the attack file %s is stored and gets null", async (name) => {
    const row = await upload("invoice", fixture("attacks", name));
    expect(row.sizeBytes).toBeGreaterThan(0);
    expect(row.einvoiceCheck).toBeNull();
  });

  it("a file that is no XML or PDF stores null, whatever its type says", async () => {
    expect((await upload("invoice", Buffer.from("hello"), "a.txt", "text/plain")).einvoiceCheck).toBeNull();
    expect((await upload("invoice", Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2]), "a.png", "image/png")).einvoiceCheck).toBeNull();
  });

  it("an XML file above 5 MiB is stored and gets null", async () => {
    const row = await upload("invoice", Buffer.alloc(5 * 1024 * 1024 + 1, 0x3c));
    expect(row.einvoiceCheck).toBeNull();
  });
});
