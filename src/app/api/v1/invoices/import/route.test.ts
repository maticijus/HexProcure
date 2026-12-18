import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { MAX_EINVOICE_BYTES } from "@/domain/einvoice";
import type { Scope } from "@/domain/scopes";
import { SESSION_COOKIE } from "@/lib/auth";
import { db, pool } from "@/lib/db";
import { apiTokens, attachments, auditEvents, invoices, suppliers } from "@/lib/db/schema";
import { hashToken } from "@/lib/services/api-tokens";
import { startSession } from "@/lib/services/sessions";
import { seedOrg, truncateAll } from "@/lib/testing/seed";
import { legacyToken } from "@/lib/testing/tokens";
import { POST } from "./route";

beforeEach(truncateAll);
afterAll(() => pool.end());

const URL_ = "http://localhost/api/v1/invoices/import";
const fixture = (name: string) =>
  readFileSync(new URL(`../../../../../lib/einvoice/__fixtures__/${name}`, import.meta.url));
const INVOICE = fixture("ubl-invoice-no-order.xml");

type Auth = Record<string, string>;

const cookie = async (userId: string): Promise<Auth> => ({ cookie: `${SESSION_COOKIE}=${await startSession(userId)}` });

async function bearer(userId: string, scopes: Scope[]): Promise<Auth> {
  const plaintext = `hxp_${randomBytes(32).toString("base64url")}`;
  await db.insert(apiTokens).values({ name: "t", tokenHash: hashToken(plaintext), userId, scopes });
  return { authorization: `Bearer ${plaintext}` };
}

/** A multipart request with a true Content-Length; `length` overrides it, null leaves it out. */
async function upload(
  auth: Auth,
  content: Uint8Array,
  { name = "invoice.xml", type = "application/xml", length }: { name?: string; type?: string; length?: string | null } = {},
) {
  const form = new FormData();
  form.set("file", new File([new Uint8Array(content)], name, { type }));
  const encoded = new Response(form);
  const body = await encoded.arrayBuffer();
  const headers: Auth = { ...auth, "content-type": encoded.headers.get("content-type")! };
  if (length !== null) headers["content-length"] = length ?? String(body.byteLength);
  return new Request(URL_, { method: "POST", headers, body });
}

const finance = async () => {
  const org = await seedOrg();
  return { org, auth: await cookie(org.finance.id) };
};

describe("POST /api/v1/invoices/import", () => {
  it("import returns a draft and writes nothing", async () => {
    const { auth } = await finance();
    const before = await db.select().from(suppliers);
    const res = await POST(await upload(auth, INVOICE));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      draft: { number: "FX-2026-002", kind: "INVOICE", currency: "EUR" },
      proposals: { supplierId: null, purchaseOrderId: null, creditedInvoiceId: null, warnings: [] },
    });
    expect(await db.select().from(invoices)).toEqual([]);
    expect(await db.select().from(attachments)).toEqual([]);
    expect(await db.select().from(auditEvents)).toEqual([]);
    expect(await db.select().from(suppliers)).toEqual(before);
  });

  it("import refuses a body over the cap by Content-Length before reading it", async () => {
    const { auth } = await finance();
    const request = await upload(auth, INVOICE, { length: String(MAX_EINVOICE_BYTES + 64 * 1024 + 1) });
    const res = await POST(request);
    expect(res.status).toBe(413);
    expect(request.bodyUsed).toBe(false);
  });

  it("import refuses a request without Content-Length", async () => {
    const { auth } = await finance();
    for (const length of [null, "lots"]) {
      const request = await upload(auth, INVOICE, { length });
      expect((await POST(request)).status).toBe(411);
      expect(request.bodyUsed).toBe(false);
    }
  });

  it("import refuses a file over the cap when Content-Length understates it", async () => {
    const { auth } = await finance();
    const over = new Uint8Array(MAX_EINVOICE_BYTES + 1);
    expect((await POST(await upload(auth, over, { length: "100" }))).status).toBe(413);
    // The size is checked before the type.
    expect((await POST(await upload(auth, over, { name: "a.pdf", type: "application/pdf", length: "100" }))).status).toBe(413);
  });

  it("refuses a file that is not XML by type or name, and a request without a file", async () => {
    const { auth } = await finance();
    expect((await POST(await upload(auth, INVOICE, { name: "a.pdf", type: "application/pdf" }))).status).toBe(400);
    expect((await POST(await upload(auth, INVOICE, { name: "a.XML", type: "" }))).status).toBe(200);
    expect((await POST(await upload(auth, INVOICE, { name: "a.bin", type: "text/xml" }))).status).toBe(200);
    const bare = new Request(URL_, {
      method: "POST",
      headers: { ...auth, "content-type": "multipart/form-data; boundary=x", "content-length": "5" },
      body: "junk!",
    });
    expect((await POST(bare)).status).toBe(400);
  });

  it("import answers 400 for entity expansion, an external entity, a DOCTYPE, deep nesting and an attribute flood", async () => {
    const { auth } = await finance();
    const attacks = {
      "billion-laughs.xml": "DOCTYPE",
      "external-entity-file.xml": "DOCTYPE",
      "external-entity-url.xml": "DOCTYPE",
      "doctype.xml": "DOCTYPE",
      "deep.xml": "TOO_DEEP",
      "attribute-flood.xml": "TOO_MANY_ATTRIBUTES",
    };
    for (const [name, rule] of Object.entries(attacks)) {
      const res = await POST(await upload(auth, fixture(`attacks/${name}`)));
      expect([name, res.status]).toEqual([name, 400]);
      expect(await res.json()).toMatchObject({ error: { code: "VALIDATION", details: { rule } } });
    }
  });

  it("an import error never contains file content", async () => {
    const { auth } = await finance();
    const marked = (from: string, to: string) => Buffer.from(INVOICE.toString("utf8").replace(from, to));
    for (const content of [
      marked("380", "MARKER"),
      marked("45.60", "MARKER"),
      marked("</Invoice>", "<MARKER></Invoice>"),
      Buffer.from("MARKER"),
    ]) {
      const res = await POST(await upload(auth, content, { name: "MARKER.xml" }));
      expect(res.status).toBe(400);
      expect(await res.text()).not.toContain("MARKER");
    }
  });

  it("only a FINANCE or ADMIN session can import", async () => {
    const { org } = await finance();
    for (const user of [org.requester, org.manager]) {
      const request = await upload(await cookie(user.id), INVOICE);
      expect((await POST(request)).status).toBe(403);
      expect(request.bodyUsed).toBe(false);
    }
    expect((await POST(await upload({}, INVOICE))).status).toBe(403);
    expect((await POST(await upload(await cookie(org.finance.id), INVOICE))).status).toBe(200);
  });

  it("a token with invoices:write and a FINANCE or ADMIN owner can import", async () => {
    const { org } = await finance();
    expect((await POST(await upload(await bearer(org.finance.id, ["invoices:write"]), INVOICE))).status).toBe(200);
    const legacy = await legacyToken(org.finance.id);
    const res = await POST(await upload({ authorization: `Bearer ${legacy.plaintext}` }, INVOICE));
    expect(res.status).toBe(200);
  });

  it("a token without invoices:write or with a REQUESTER owner is refused", async () => {
    const { org } = await finance();
    const reader = await POST(await upload(await bearer(org.finance.id, ["invoices:read"]), INVOICE));
    expect(reader.status).toBe(403);
    expect(await reader.json()).toMatchObject({ error: { message: "Token lacks scope invoices:write" } });
    const requester = await upload(await bearer(org.requester.id, ["invoices:write"]), INVOICE);
    expect((await POST(requester)).status).toBe(403);
    expect(requester.bodyUsed).toBe(false);
  });
});
