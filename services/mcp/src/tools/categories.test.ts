import { describe, it, expect } from "vitest";
import { connectTo, created, parsed } from "../fake-api.test-support.js";

const SUP = "11111111-1111-4111-8111-111111111111";
const CC = "22222222-2222-4222-8222-222222222222";
const SOFT = "33333333-3333-4333-8333-333333333333";
const SOFT2 = "44444444-4444-4444-8444-444444444444";
const HW = "55555555-5555-4555-8555-555555555555";
const categories = { categories: [{ id: SOFT, name: "Software", parentId: null }, { id: HW, name: "Hardware", parentId: null }, { id: SOFT2, name: "software", parentId: HW }] };
const base = { "GET /meta/options": { suppliers: [{ id: SUP, name: "Acme GmbH" }], costCenters: [{ id: CC, name: "IT" }] }, "POST /requisitions": created({ id: "r1", status: "DRAFT" }) };
const draft = (client: Awaited<ReturnType<typeof connectTo>>["client"], category: string | undefined) =>
  client.callTool({ name: "draft_requisition", arguments: { supplier: SUP, cost_center: CC, lines: [{ description: "Licence", quantity: 1, unit_price_minor: 100, ...(category ? { category } : {}) }] } });

describe("list_categories", () => {
  it("lists the category tree", async () => {
    const { client, calls } = await connectTo({ "GET /categories": categories });
    const out = parsed(await client.callTool({ name: "list_categories", arguments: {} }));
    expect(out.categories).toHaveLength(3);
    expect(calls[0].path).toBe("/categories");
  });
});

describe("draft_requisition line category", () => {
  it("resolves an exact id and sends categoryId on that line only", async () => {
    const { client, calls } = await connectTo({ ...base, "GET /categories": categories });
    await draft(client, HW);
    const body = calls.find((c) => c.method === "POST")!.body as { lines: Record<string, unknown>[] };
    expect(body.lines[0]).toMatchObject({ categoryId: HW });
  });

  it("does not fetch categories or send categoryId when no line has one", async () => {
    const { client, calls } = await connectTo(base);
    await draft(client, undefined);
    expect(calls.some((c) => c.path === "/categories")).toBe(false);
    expect((calls.find((c) => c.method === "POST")!.body as { lines: Record<string, unknown>[] }).lines[0]).not.toHaveProperty("categoryId");
  });

  it("never guesses between categories that share a name: it lists them as candidates and creates nothing", async () => {
    const { client, calls } = await connectTo({ ...base, "GET /categories": categories });
    const out = parsed(await draft(client, "software"));
    expect(out.created).toBe(false);
    expect(out.missing_fields).toEqual([{ field: "lines[0].category", reason: expect.stringMatching(/no exact match/i), candidates: [{ id: SOFT, name: "Software", path: "Software" }, { id: SOFT2, name: "software", path: "Hardware > software" }] }]);
    expect(calls.some((c) => c.method === "POST")).toBe(false);
  });

  it("reports an unknown category with candidates", async () => {
    const { client } = await connectTo({ ...base, "GET /categories": categories });
    const out = parsed(await draft(client, "Furniture"));
    expect(out.missing_fields[0]).toMatchObject({ field: "lines[0].category" });
    expect(out.missing_fields[0].candidates.length).toBeGreaterThan(0);
  });
});

describe("category on create_rfq and draft_contract", () => {
  const rfqArgs = { title: "T", lines: [{ description: "x", quantity: 1 }], suppliers: [SUP], request_id: "c1" };
  const routes = { ...base, "POST /rfqs": created({ id: "r", number: "R", status: "DRAFT" }), "POST /contracts": created({ id: "c", status: "DRAFT" }), "GET /categories": categories };

  it("sends categoryId when the category matches exactly", async () => {
    const { client, calls } = await connectTo(routes);
    await client.callTool({ name: "create_rfq", arguments: { ...rfqArgs, category: "hardware" } });
    await client.callTool({ name: "draft_contract", arguments: { supplier: SUP, title: "T", type: "MSA", start_date: "2027-01-01", category: HW, request_id: "c2" } });
    const bodies = calls.filter((c) => c.method === "POST").map((c) => c.body as { categoryId?: string });
    expect(bodies.map((b) => b.categoryId)).toEqual([HW, HW]);
  });

  it("creates nothing for a category that is unknown or ambiguous", async () => {
    const { client, calls } = await connectTo(routes);
    for (const category of ["software", "Furniture"]) {
      const out = parsed(await client.callTool({ name: "create_rfq", arguments: { ...rfqArgs, category } }));
      expect(out.created).toBe(false);
      expect(out.missing_fields[0]).toMatchObject({ field: "category" });
    }
    expect(calls.some((c) => c.method === "POST")).toBe(false);
  });

  it("does not fetch categories when none is given", async () => {
    const { client, calls } = await connectTo(routes);
    await client.callTool({ name: "create_rfq", arguments: rfqArgs });
    expect(calls.some((c) => c.path === "/categories")).toBe(false);
  });
});
