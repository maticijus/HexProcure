import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { MAX_EINVOICE_BYTES } from "@/domain/einvoice";
import { MAX_PDF_BYTES, PDF_REFUSALS } from "@/domain/einvoice-pdf";
import { EN16931_RULES } from "@/domain/en16931/rules";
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
const PDF_BODY_CAP = MAX_PDF_BYTES + 64 * 1024;
const pdfOfSize = (size: number) => {
  const bytes = new Uint8Array(size);
  bytes.set(new TextEncoder().encode("%PDF-"));
  return bytes;
};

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
    const request = await upload(auth, INVOICE, { length: String(PDF_BODY_CAP + 1) });
    const res = await POST(request);
    expect(res.status).toBe(413);
    expect(request.bodyUsed).toBe(false);
    // Only a PDF may be that large, so the answer names the PDF cap, not the XML one.
    expect(await res.json()).toMatchObject({ error: { message: PDF_REFUSALS.PDF_TOO_LARGE } });
  });

  it("a body over the cap of its container answers 413 with a true Content-Length", async () => {
    const { auth } = await finance();
    const xml = await POST(await upload(auth, new Uint8Array(MAX_EINVOICE_BYTES + 1)));
    expect(xml.status).toBe(413);
    expect(await xml.json()).toMatchObject({ error: { message: "The file is larger than 5 MiB." } });
    const pdf = await POST(await upload(auth, pdfOfSize(MAX_PDF_BYTES + 1), { name: "a.pdf", type: "application/pdf" }));
    expect(pdf.status).toBe(413);
    expect(await pdf.json()).toMatchObject({ error: { message: PDF_REFUSALS.PDF_TOO_LARGE } });
    // A PDF of the XML size is under its own cap: the reader answers, not the size check.
    const small = await POST(await upload(auth, pdfOfSize(MAX_EINVOICE_BYTES + 1), { name: "a.pdf" }));
    expect(small.status).toBe(400);
  });

  it("a PDF over its cap answers 413 when Content-Length understates it", async () => {
    const { auth } = await finance();
    const res = await POST(await upload(auth, pdfOfSize(MAX_PDF_BYTES + 1), { name: "a.pdf", length: "100" }));
    expect(res.status).toBe(413);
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

  it("the bytes decide the container, not the declared type or the name, and a request without a file is refused", async () => {
    const { auth } = await finance();
    const asXml = await POST(await upload(auth, INVOICE, { name: "a.pdf", type: "application/pdf" }));
    expect(asXml.status).toBe(200);
    expect((await asXml.json()).source).toEqual({ container: "XML", attachmentName: null });
    const asPdf = await POST(await upload(auth, fixture("pdf/cii-classic.pdf"), { name: "a.xml", type: "text/xml" }));
    expect(asPdf.status).toBe(200);
    expect((await asPdf.json()).source).toEqual({ container: "PDF", attachmentName: "factur-x.xml" });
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

  it("answers the rule check and the source for each own fixture", async () => {
    const { auth } = await finance();
    const syntax: Record<string, string> = {
      "ubl-invoice.xml": "UBL",
      "ubl-credit-note.xml": "UBL",
      "ubl-invoice-no-order.xml": "UBL",
      "cii-invoice.xml": "CII",
      "cii-credit-note.xml": "CII",
    };
    for (const [name, expected] of Object.entries(syntax)) {
      const res = await POST(await upload(auth, fixture(name)));
      expect([name, res.status]).toEqual([name, 200]);
      const body = await res.json();
      expect(body.validation).toMatchObject({ syntax: expected, rulesRun: EN16931_RULES.length });
      expect(body.validation.failed).toBeInstanceOf(Array);
      expect(body.validation.structure).toBeDefined();
      expect(body.source).toEqual({ container: "XML", attachmentName: null });
      expect(body.draft).toBeDefined();
      expect(body.proposals).toBeDefined();
    }
  });

  it("an official example answers a result with the registered rule count", async () => {
    const { auth } = await finance();
    const res = await POST(await upload(auth, fixture("en16931/examples-ubl/guide-example1.xml")));
    expect(res.status).toBe(200);
    expect((await res.json()).validation.rulesRun).toBe(EN16931_RULES.length);
  });

  it("a PDF answers the draft of its XML twin and names the container", async () => {
    const { auth } = await finance();
    const twin = await (await POST(await upload(auth, fixture("cii-invoice.xml")))).json();
    const res = await POST(await upload(auth, fixture("pdf/cii-classic.pdf"), { name: "a.pdf", type: "application/pdf" }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.draft).toEqual(twin.draft);
    expect(body.proposals).toEqual(twin.proposals);
    expect(body.validation).toEqual(twin.validation);
    expect(body.source).toEqual({ container: "PDF", attachmentName: "factur-x.xml" });
    for (const name of ["name-xrechnung.pdf", "name-zugferd.pdf"]) {
      const named = await POST(await upload(auth, fixture(`pdf/${name}`), { name, type: "application/pdf" }));
      expect([name, named.status]).toEqual([name, 200]);
    }
  });

  it("each PDF refusal that the reader can raise answers 400 with its rule and sentence", async () => {
    const { auth } = await finance();
    const files = {
      "encrypt.pdf": "PDF_ENCRYPTED",
      "truncated.pdf": "PDF_DAMAGED",
      "filter-chain.pdf": "PDF_UNSUPPORTED",
      "objects-60000.pdf": "PDF_LIMIT",
      "no-attachment.pdf": "PDF_NO_EINVOICE",
      "unknown-name.pdf": "PDF_NO_EINVOICE",
      "two-known-names.pdf": "PDF_SEVERAL_EINVOICES",
    } as const;
    for (const [name, rule] of Object.entries(files)) {
      const res = await POST(await upload(auth, fixture(`pdf/attacks/${name}`), { name, type: "application/pdf" }));
      expect([name, res.status]).toEqual([name, 400]);
      const body = await res.json();
      expect(body).toMatchObject({ error: { code: "VALIDATION", message: PDF_REFUSALS[rule], details: { rule } } });
      expect(body.error.details.validation).toBeUndefined();
    }
    const marker = new TextEncoder().encode("%PDF-MARKER");
    const bare = await POST(await upload(auth, marker, { name: "MARKER.pdf" }));
    expect(bare.status).toBe(400);
    expect(await bare.text()).not.toContain("MARKER");
  });

  it("the XML attacks inside a PDF are refused with the rule of their bare twins", async () => {
    const { auth } = await finance();
    const attacks = {
      "xml-doctype.pdf": "DOCTYPE",
      "xml-billion-laughs.pdf": "DOCTYPE",
      "xml-deep.pdf": "TOO_DEEP",
      "xml-attribute-flood.pdf": "TOO_MANY_ATTRIBUTES",
    };
    for (const [name, rule] of Object.entries(attacks)) {
      const res = await POST(await upload(auth, fixture(`pdf/attacks/${name}`), { name, type: "application/pdf" }));
      expect([name, res.status]).toEqual([name, 400]);
      expect(await res.json()).toMatchObject({ error: { details: { rule } } });
    }
  });

  it("a file the mapper refuses answers 400 with the sentence of today and the rule check when it could be read", async () => {
    const { auth } = await finance();
    const text = INVOICE.toString("utf8");
    const refused = Buffer.from(text.replace("<cbc:InvoiceTypeCode>380", "<cbc:InvoiceTypeCode>999"));
    expect(refused.equals(INVOICE)).toBe(false);
    const res = await POST(await upload(auth, refused));
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toMatchObject({
      code: "VALIDATION",
      message: "The document type code is not supported.",
      details: { rule: "UNSUPPORTED_TYPE_CODE", validation: { syntax: "UBL", rulesRun: EN16931_RULES.length } },
    });
    // A file that is not well formed gave no tree: no rule check.
    const broken = await POST(await upload(auth, Buffer.from("<Invoice>")));
    expect((await broken.json()).error.details.validation).toBeUndefined();
  });

  it("a PDF import writes nothing", async () => {
    const { auth } = await finance();
    await POST(await upload(auth, fixture("pdf/cii-classic.pdf"), { name: "a.pdf" }));
    expect(await db.select().from(invoices)).toEqual([]);
    expect(await db.select().from(attachments)).toEqual([]);
    expect(await db.select().from(auditEvents)).toEqual([]);
  });

  it("a token without invoices:write and a REQUESTER are refused before the body is read, for a PDF too", async () => {
    const { org } = await finance();
    const pdf = fixture("pdf/cii-classic.pdf");
    const reader = await upload(await bearer(org.finance.id, ["invoices:read"]), pdf, { name: "a.pdf" });
    expect((await POST(reader)).status).toBe(403);
    expect(reader.bodyUsed).toBe(false);
    const requester = await upload(await cookie(org.requester.id), pdf, { name: "a.pdf" });
    expect((await POST(requester)).status).toBe(403);
    expect(requester.bodyUsed).toBe(false);
  });
});
