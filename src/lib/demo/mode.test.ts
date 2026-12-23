import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { integrationEvents } from "@/lib/db/schema";
import { clearConnectors, dispatchPendingEvents } from "@/lib/integrations/dispatch";
import { createEmailConnector } from "@/lib/integrations/email";
import { getLlmProvider, NoopLlmProvider } from "@/lib/integrations/llm-provider";
import { registerConfiguredConnectors } from "@/lib/integrations/registry";
import { defaultMailTransport } from "@/lib/services/po-document";
import { readS3Config } from "@/lib/storage/create-file-store";
import { isDemo, isDemoImport, isDemoRefused } from "./mode";

vi.mock("@/lib/api/helpers", async (original) => ({
  ...(await original<typeof import("@/lib/api/helpers")>()),
  getActor: async () => ({ id: "00000000-0000-4000-8000-000000000001", role: "ADMIN" }),
}));

afterEach(() => vi.unstubAllEnvs());

describe("isDemo", () => {
  it("is on only for the exact value 1", () => {
    expect(isDemo({ HEXPROCURE_DEMO: "1" })).toBe(true);
    for (const value of [undefined, "", "0", "true", " 1"]) expect(isDemo({ HEXPROCURE_DEMO: value }), String(value)).toBe(false);
  });
});

describe("isDemoRefused", () => {
  it("matches the way the router reads a path: trailing slash, case, encoding, HEAD", () => {
    for (const path of ["/api/v1/auth/tokens/", "/api/v1/auth//tokens", "/API/V1/Auth/Tokens", "/api/v1/auth/%74okens"]) {
      expect(isDemoRefused("POST", path), path).toBe(true);
    }
    expect(isDemoRefused("PATCH", "/api/v1/users/a%2Fb")).toBe(true);
    expect(isDemoRefused("HEAD", "/api/v1/integrations/qbo/callback")).toBe(true);
    expect(isDemoRefused("POST", "/api/v1/%E0%A4%A")).toBe(true); // undecodable: refuse
  });

  it("leaves procure-to-pay, the e-invoice import and reads alone", () => {
    for (const [method, path] of [
      ["POST", "/api/v1/requisitions"], ["POST", "/api/v1/invoices/import"], ["POST", "/api/v1/auth/login"],
      ["GET", "/api/v1/users"], ["GET", "/api/v1/auth/tokens"], ["GET", "/api/v1/attachments"],
    ]) expect(isDemoRefused(method, path), `${method} ${path}`).toBe(false);
  });

  it("knows the e-invoice import in any spelling", () => {
    expect(isDemoImport("POST", "/api/v1/Invoices/%69mport/")).toBe(true);
    expect(isDemoImport("POST", "/api/v1/invoices")).toBe(false);
  });
});

describe("outbound integrations in the demo, whatever the environment holds", () => {
  let dir: string;
  const fetchMock = vi.fn(async () => new Response("ok", { status: 200 }));

  beforeEach(async () => {
    await db.execute(sql`TRUNCATE integration_events CASCADE`);
    dir = await mkdtemp(join(tmpdir(), "hx-demo-"));
    clearConnectors();
    fetchMock.mockClear();
    vi.stubGlobal("fetch", fetchMock);
    vi.stubEnv("HEXPROCURE_DEMO", "1");
    vi.stubEnv("SMTP_URL", "smtp://mail.test:25");
    vi.stubEnv("INTEGRATION_WEBHOOK_URL", "https://example.test/hook");
    vi.stubEnv("INTEGRATION_CSV_DIR", dir);
    vi.stubEnv("QBO_CLIENT_ID", "id");
    vi.stubEnv("QBO_CLIENT_SECRET", "secret");
    vi.stubEnv("INTEGRATION_OCR_URL", "http://ocr.test:8100");
    vi.stubEnv("ANTHROPIC_API_KEY", "key");
    vi.stubEnv("S3_BUCKET", "bucket");
    vi.stubEnv("S3_REGION", "eu-central-1");
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    clearConnectors();
    await rm(dir, { recursive: true, force: true });
  });

  it("registers no webhook, CSV or QuickBooks connector", async () => {
    await db.insert(integrationEvents).values({
      eventType: "INVOICE_APPROVED",
      payload: { invoiceId: "i1", invoiceNumber: "N1", supplier: "S", currency: "EUR", totalMinor: 100 },
    });
    registerConfiguredConnectors();
    await dispatchPendingEvents();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await readdir(dir)).toEqual([]);
  });

  it("has no mail transport", async () => {
    expect(defaultMailTransport()).toBeNull();
    const result = await createEmailConnector().deliver({
      id: "e1",
      type: "APPROVAL_REQUESTED",
      payload: { to: ["max@hex.test"], requisitionId: "r1", totalMinor: 1, currency: "EUR" },
    });
    expect(result).toEqual({ ok: true, response: { skipped: true } });
  });

  it("has no LLM provider and no S3 bucket", () => {
    expect(getLlmProvider()).toBeInstanceOf(NoopLlmProvider);
    expect(readS3Config(process.env)).toBeNull();
  });

  it("reads no OCR URL", async () => {
    const { POST } = await import("@/app/api/v1/invoices/extract/route");
    const res = await POST(new Request("http://localhost/api/v1/invoices/extract", { method: "POST" }));
    expect(res.status).toBe(501);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
