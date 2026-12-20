import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { db, pool } from "@/lib/db";
import { attachments } from "@/lib/db/schema";
import { seedReadFixture } from "@/lib/testing/read-fixture";
import { truncateAll } from "@/lib/testing/seed";
import { SESSION_COOKIE } from "@/lib/auth";
import { startSession } from "@/lib/services/sessions";
import { createApiToken } from "@/lib/services/api-tokens";
import { EN16931_RULES } from "@/domain/en16931/rules";
import { GET } from "./route";

beforeEach(truncateAll);
afterAll(() => pool.end());

const ctx = (id: string) => ({ params: Promise.resolve({ id }) });

async function withStoredCheck() {
  const f = await seedReadFixture();
  await db.insert(attachments).values({
    entityType: "invoice", entityId: f.invoice.id, filename: "a.xml", mimeType: "application/xml", sizeBytes: 1,
    storageKey: `k-${crypto.randomUUID()}`, uploadedByUserId: f.finance.id,
    einvoiceCheck: {
      v: 1, artefact: "1.3.17", syntax: "UBL", container: "XML", rulesRun: 12,
      failed: [{ id: "BR-02", level: "fatal", count: 1 }, { id: "BR-CO-14", level: "warning", count: 1, lines: [3] }],
      structure: { foreignNamespaceElements: 0, unreadElements: 1 },
    },
  });
  return f;
}

// The read joins each rule sentence by id; take it from the rule table.
const sentenceOf = (id: string) => EN16931_RULES.find((r) => r.id === id)?.sentence;

const expected = {
  v: 1, artefact: "1.3.17", syntax: "UBL", container: "XML", rulesRun: 12,
  failed: [
    { id: "BR-02", level: "fatal", count: 1, sentence: sentenceOf("BR-02") },
    { id: "BR-CO-14", level: "warning", count: 1, lines: [3], sentence: sentenceOf("BR-CO-14") },
  ],
  structure: { foreignNamespaceElements: 0, unreadElements: 1 },
};

describe("GET /api/v1/invoices/:id einvoiceCheck", () => {
  it("is returned for a FINANCE session", async () => {
    const f = await withStoredCheck();
    const cookie = `${SESSION_COOKIE}=${await startSession(f.finance.id)}`;
    const res = await GET(new Request("http://x", { headers: { cookie } }), ctx(f.invoice.id));
    expect(res.status).toBe(200);
    expect((await res.json()).einvoiceCheck).toEqual({ ...expected, source: { filename: "a.xml", uploadedBy: f.finance.name, uploadedAt: expect.any(String) } });
  });

  it("is returned for a token with invoices:read", async () => {
    const f = await withStoredCheck();
    const { plaintext } = await createApiToken({ name: "r", userId: f.finance.id, scopes: ["invoices:read"] });
    const res = await GET(new Request(`http://x/api/v1/invoices/${f.invoice.id}`, { headers: { authorization: `Bearer ${plaintext}` } }), ctx(f.invoice.id));
    expect(res.status).toBe(200);
    expect((await res.json()).einvoiceCheck).toEqual({ ...expected, source: { filename: "a.xml", uploadedBy: f.finance.name, uploadedAt: expect.any(String) } });
  });

  it("is null when no attachment holds a result", async () => {
    const f = await seedReadFixture();
    const res = await GET(new Request("http://x", { headers: f.auth }), ctx(f.invoice.id));
    expect((await res.json()).einvoiceCheck).toBeNull();
  });
});
