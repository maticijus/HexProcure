import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { pool } from "@/lib/db";
import { definePack, locales } from "@/lib/i18n";
import { en } from "@/lib/i18n/en";
import { seedReadFixture } from "@/lib/testing/read-fixture";
import { truncateAll } from "@/lib/testing/seed";
import { GET as entities } from "./meta/entities/route";
import { POST as extract } from "./invoices/extract/route";

beforeEach(truncateAll);
afterAll(() => pool.end());
afterEach(() => {
  delete locales.alt;
  delete process.env.HEXPROCURE_LOCALE;
  delete process.env.INTEGRATION_OCR_URL;
});

async function underLocales(call: () => Promise<Response>) {
  locales.alt = definePack(
    "xx-alt",
    Object.fromEntries(Object.entries(en).map(([k, v]) => [k, `~${v}~`])) as Record<keyof typeof en, string>,
  );
  const results: { status: number; body: unknown }[] = [];
  for (const locale of ["en", "alt"]) {
    process.env.HEXPROCURE_LOCALE = locale;
    const res = await call();
    results.push({ status: res.status, body: await res.json() });
  }
  return results;
}

describe("API responses are not translated", () => {
  it("GET /meta/entities returns ids and raw fields, identical in every locale", async () => {
    const f = await seedReadFixture();
    for (const type of ["requisition", "purchase_order", "invoice"]) {
      const [a, b] = await underLocales(() => entities(new Request(`http://x/e?type=${type}`, { headers: f.auth })));
      expect(a.status).toBe(200);
      expect(b).toEqual(a);
      const first = (a.body as { entities: Record<string, unknown>[] }).entities[0];
      expect(first).toHaveProperty("id");
      expect(first).not.toHaveProperty("label");
    }
    const [req] = await underLocales(() => entities(new Request("http://x/e?type=requisition", { headers: f.auth })));
    expect((req.body as { entities: { status: string }[] }).entities[0].status).toBe("ORDERED");
  });

  it("POST /invoices/extract rejects a bad file with the stable VALIDATION code and English message in every locale", async () => {
    const f = await seedReadFixture();
    process.env.INTEGRATION_OCR_URL = "http://ocr.invalid";
    const call = () => {
      const form = new FormData();
      form.set("file", new File(["x"], "a.txt", { type: "text/plain" }));
      return extract(new Request("http://x/x", { method: "POST", headers: f.auth, body: form }));
    };
    const [a, b] = await underLocales(call);
    expect(a.status).toBe(400);
    expect(a.body).toEqual({ error: { code: "VALIDATION", message: "Invoice file must be a PDF, PNG or JPEG" } });
    expect(b).toEqual(a);
  });
});
