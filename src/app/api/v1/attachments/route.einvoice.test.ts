import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { db, pool } from "@/lib/db";
import { attachments } from "@/lib/db/schema";
import { seedReadFixture } from "@/lib/testing/read-fixture";
import { truncateAll } from "@/lib/testing/seed";
import { SESSION_COOKIE } from "@/lib/auth";
import { startSession } from "@/lib/services/sessions";
import { GET, POST } from "./route";

beforeEach(truncateAll);
afterAll(() => pool.end());

const fixture = (name: string) => readFileSync(path.join(__dirname, "../../../../lib/einvoice/__fixtures__", name));

async function setup() {
  const f = await seedReadFixture();
  return { f, cookie: `${SESSION_COOKIE}=${await startSession(f.finance.id)}` };
}

function upload(cookie: string, entityId: string, content: Buffer, extra: Record<string, string> = {}) {
  const form = new FormData();
  form.set("file", new File([new Uint8Array(content)], "a.xml", { type: "application/xml" }));
  form.set("entityType", "invoice");
  form.set("entityId", entityId);
  for (const [k, v] of Object.entries(extra)) form.set(k, v);
  return POST(new Request("http://x/api/v1/attachments", { method: "POST", headers: { cookie }, body: form }));
}

describe("POST /api/v1/attachments with an e-invoice", () => {
  it("answers as before and stores the summary", async () => {
    const { f, cookie } = await setup();
    const res = await upload(cookie, f.invoice.id, fixture("ubl-invoice.xml"));
    expect(res.status).toBe(201);
    expect(Object.keys(await res.json()).sort()).toEqual(["filename", "id", "sizeBytes"]);
    const [row] = await db.select().from(attachments);
    expect(row.einvoiceCheck).toMatchObject({ v: 1, syntax: "UBL" });
  });

  it("an attack file is answered 201, stored, and has no summary", async () => {
    const { f, cookie } = await setup();
    expect((await upload(cookie, f.invoice.id, fixture("attacks/doctype.xml"))).status).toBe(201);
    const [row] = await db.select().from(attachments);
    expect(row.einvoiceCheck).toBeNull();
  });

  it("a form field named einvoiceCheck is ignored", async () => {
    const { f, cookie } = await setup();
    const forged = JSON.stringify({ v: 1, artefact: "1.3.17", syntax: "UBL", container: "XML", rulesRun: 999, failed: [], structure: { foreignNamespaceElements: 0, unreadElements: 0 } });
    expect((await upload(cookie, f.invoice.id, Buffer.from("not xml"), { einvoiceCheck: forged })).status).toBe(201);
    expect((await upload(cookie, f.invoice.id, fixture("ubl-invoice.xml"), { einvoiceCheck: forged })).status).toBe(201);
    const rows = await db.select().from(attachments);
    expect(rows).toHaveLength(2);
    expect(rows.some((r) => (r.einvoiceCheck as { rulesRun?: number } | null)?.rulesRun === 999)).toBe(false);
    expect(rows.filter((r) => r.einvoiceCheck === null)).toHaveLength(1);
  });

  it("the list answer has the same keys as before and no summary", async () => {
    const { f, cookie } = await setup();
    await upload(cookie, f.invoice.id, fixture("ubl-invoice.xml"));
    const res = await GET(new Request("http://x/api/v1/attachments", { headers: { cookie } }));
    const [item] = (await res.json()).attachments;
    expect(Object.keys(item).sort()).toEqual(["createdAt", "entityId", "entityType", "filename", "id", "sizeBytes", "uploadedByUserId"]);
  });
});
