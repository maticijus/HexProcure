import { describe, it, expect } from "vitest";
import { ApiError } from "../api.js";
import { connectTo, created, parsed, text } from "../fake-api.test-support.js";

const SUP = "11111111-1111-4111-8111-111111111111";
const CC = "33333333-3333-4333-8333-333333333333";
const options = { suppliers: [{ id: SUP, name: "Acme GmbH" }], costCenters: [{ id: CC, name: "IT" }] };
type Conn = Awaited<ReturnType<typeof connectTo>>["client"];
const call = (client: Conn, name: string, args: Record<string, unknown> = {}) => client.callTool({ name, arguments: args });

describe("list_contracts and contracts_expiring", () => {
  it("pass filters through and tolerate optional value and notes fields", async () => {
    const { client, calls } = await connectTo({
      "GET /contracts": { contracts: [{ id: "c1", title: "MSA", currency: "EUR" }], limit: 50, offset: 0 },
      "GET /contracts/expiring": { days: 30, contracts: [{ id: "c2", currency: "EUR", totalValueMinor: 500_000 }] },
    });
    const list = parsed(await call(client, "list_contracts", { status: "ACTIVE", supplier_id: SUP, limit: 10 }));
    expect(list.contracts[0]).toMatchObject({ id: "c1" });
    expect(calls[0].query).toEqual({ status: "ACTIVE", supplierId: SUP, limit: 10 });
    const exp = parsed(await call(client, "contracts_expiring", { days: 30 }));
    expect(exp.contracts[0].totalValueFormatted).toBe("€5,000.00");
    expect(calls[1].query).toEqual({ days: 30 });
  });

  it("rejects out-of-range arguments", async () => {
    const { client, calls } = await connectTo({});
    for (const [name, args] of [["contracts_expiring", { days: 0 }], ["list_contracts", { status: "BOGUS" }], ["list_contracts", { limit: 101 }]] as const) {
      expect((await call(client, name, args).catch(() => ({ isError: true }))).isError).toBe(true);
    }
    expect(calls).toHaveLength(0);
  });
});

describe("draft_contract", () => {
  const args = { supplier: "acme gmbh", title: "Cloud hosting", type: "SERVICE", start_date: "2027-01-01", end_date: "2027-12-31", notice_period_days: 60, total_value_minor: 1_200_000, currency: "EUR", request_id: "contract-1" };
  const routes = (extra: Record<string, unknown> = {}) => ({
    "GET /meta/options": options,
    "POST /contracts": created({ id: "c9", status: "DRAFT", title: "Cloud hosting" }),
    ...extra,
  });

  it("creates a DRAFT (the app sets the owner) and says a human must activate it", async () => {
    const { client, calls } = await connectTo(routes());
    const out = parsed(await call(client, "draft_contract", args));
    expect(out).toMatchObject({ created: true, contract: { id: "c9" } });
    expect(out.next).toMatch(/human.*activate/is);
    const post = calls.find((c) => c.method === "POST")!;
    expect(post.idempotencyKey).toBe("contract-1");
    expect(post.body).toEqual({ supplierId: SUP, title: "Cloud hosting", type: "SERVICE", startDate: "2027-01-01", endDate: "2027-12-31", noticePeriodDays: 60, totalValueMinor: 1_200_000, currency: "EUR" });
  });

  it("creates nothing for an unmatched supplier", async () => {
    const { client, calls } = await connectTo(routes());
    const out = parsed(await call(client, "draft_contract", { ...args, supplier: "Acme" }));
    expect(out.created).toBe(false);
    expect(out.missing_fields[0]).toMatchObject({ field: "supplier" });
    expect(calls.some((c) => c.method === "POST")).toBe(false);
  });

  it("surfaces the role refusal and validation errors", async () => {
    const forbidden = await connectTo(routes({ "POST /contracts": new ApiError(403, "FORBIDDEN", "Requires ADMIN or FINANCE") }));
    const res = await call(forbidden.client, "draft_contract", args);
    expect(res.isError).toBe(true);
    expect(text(res)).toMatch(/ADMIN or FINANCE/);
    const invalid = await connectTo(routes({ "POST /contracts": new ApiError(400, "VALIDATION", "endDate may not be before startDate") }));
    expect(text(await call(invalid.client, "draft_contract", args))).toMatch(/endDate may not be before startDate/);
  });

  it("rejects bad arguments before any call", async () => {
    const { client, calls } = await connectTo({});
    for (const bad of [{ ...args, type: "OTHERS" }, { ...args, start_date: "01.01.2027" }, { ...args, total_value_minor: -1 }, { ...args, notice_period_days: 5000 }, { ...args, title: "" }]) {
      expect((await call(client, "draft_contract", bad).catch(() => ({ isError: true }))).isError).toBe(true);
    }
    expect(calls).toHaveLength(0);
  });

  it("has no tool to activate, renew, terminate or delete a contract", async () => {
    const { client } = await connectTo({});
    const names = (await client.listTools()).tools.map((t) => t.name);
    expect(names.filter((n) => /activate|renew|terminate|delete|cancel/.test(n))).toEqual([]);
  });
});
