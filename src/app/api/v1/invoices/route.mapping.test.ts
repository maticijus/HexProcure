import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { db, pool } from "@/lib/db";
import { invoices } from "@/lib/db/schema";
import { truncateAll } from "@/lib/testing/seed";
import { seedReadFixture } from "@/lib/testing/read-fixture";
import { legacyToken } from "@/lib/testing/tokens";
import { POST as create } from "./route";
import { GET as detail } from "./[id]/route";

beforeEach(truncateAll);
afterAll(() => pool.end());

const ctx = (id: string) => ({ params: Promise.resolve({ id }) });

async function setup() {
  const f = await seedReadFixture();
  const auth = { authorization: `Bearer ${(await legacyToken(f.finance.id)).plaintext}` };
  const headers = { ...auth, "content-type": "application/json" };
  const post = (body: unknown, extra: Record<string, string> = {}) =>
    create(new Request("http://x/api/v1/invoices", { method: "POST", headers: { ...headers, ...extra }, body: JSON.stringify(body) }));
  const body = (over: Record<string, unknown> = {}, line: Record<string, unknown> = {}) => ({
    supplierId: f.supplier.id,
    purchaseOrderId: f.po.id,
    number: "INV-M",
    lines: [{ poLineId: f.line.id, quantity: 3, unitPriceMinor: 1000, taxRateBps: 1900, ...line }],
    ...over,
  });
  return { f: { ...f, auth }, post, body };
}

describe("POST /api/v1/invoices: the tax category of a line", () => {
  it("saves a reverse charge line with its code and the read says so", async () => {
    const { f, post, body } = await setup();
    const res = await post(body({}, { taxCategory: "AE", taxRateBps: null }));
    expect(res.status).toBe(201);
    const { id } = await res.json();
    const read = await detail(new Request("http://x/i", { headers: f.auth }), ctx(id));
    expect((await read.json()).lines.map((l: { taxCategory: string | null }) => l.taxCategory)).toEqual(["AE"]);
  });

  it("an old body without the field saves as before and reads null", async () => {
    const { f, post, body } = await setup();
    const res = await post(body());
    expect(res.status).toBe(201);
    const read = await detail(new Request("http://x/i", { headers: f.auth }), ctx((await res.json()).id));
    expect((await read.json()).lines[0].taxCategory).toBeNull();
  });

  it("accepts null", async () => {
    const { post, body } = await setup();
    expect((await post(body({}, { taxCategory: null }))).status).toBe(201);
  });

  it.each(["X", "s", "", "<b>S</b>", "1 MiB", 5, {}, [], true])("answers 400 for a category of %j", async (value) => {
    const bad = value === "1 MiB" ? "S".repeat(1_048_576) : value;
    const { post, body } = await setup();
    const res = await post(body({}, { taxCategory: bad }));
    expect(res.status).toBe(400);
    expect((await res.json()).error.code).toBe("VALIDATION");
    expect(await db.select().from(invoices)).toHaveLength(1);
  });
});

describe("POST /api/v1/invoices: a body field of the wrong type", () => {
  it.each([
    ["number", 5],
    ["number", {}],
    ["supplierId", {}],
    ["supplierId", 7],
    ["purchaseOrderId", {}],
    ["currency", 5],
    ["issueDate", 20261101],
    ["dueDate", {}],
    ["kind", 3],
    ["creditedInvoiceId", {}],
    ["statedTaxMinor", "5"],
    ["paymentTermsDays", {}],
  ])("answers 400 for %s = %j", async (field, value) => {
    const { post, body } = await setup();
    const res = await post(body({ [field]: value }));
    expect(res.status).toBe(400);
    expect((await res.json()).error.code).toBe("VALIDATION");
  });

  it("answers 400 for a line that is not an object or a line field of the wrong type", async () => {
    const { post, body } = await setup();
    for (const lines of [[5], [null], ["x"], [{ poLineId: {}, quantity: 1, unitPriceMinor: 1 }], [{ description: 5, quantity: 1, unitPriceMinor: 1 }], [{ costCenterId: {}, quantity: 1, unitPriceMinor: 1 }]]) {
      const res = await post(body({ lines }));
      expect(res.status, JSON.stringify(lines)).toBe(400);
    }
  });

  it("answers 400 for the bare body from the acceptance line", async () => {
    const { post } = await setup();
    expect((await post({ number: 5 })).status).toBe(400);
  });
});
