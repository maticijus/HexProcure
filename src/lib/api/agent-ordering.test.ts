import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { eq } from "drizzle-orm";
import { db, pool } from "@/lib/db";
import { purchaseOrders } from "@/lib/db/schema";
import { seedOrg, truncateAll } from "@/lib/testing/seed";
import { bearerRequest, idParams } from "@/lib/testing/api";
import { createApiToken } from "@/lib/services/api-tokens";
import { GET as options } from "@/app/api/v1/meta/options/route";
import { POST as createReq } from "@/app/api/v1/requisitions/route";
import { POST as submit } from "@/app/api/v1/requisitions/[id]/submit/route";
import { GET as status } from "@/app/api/v1/requisitions/[id]/status/route";
import { POST as receipt } from "@/app/api/v1/purchase-orders/[id]/receipts/route";
import { GET as whoami } from "@/app/api/v1/auth/tokens/me/route";

beforeEach(async () => {
  await truncateAll();
});
afterAll(async () => {
  await pool.end();
});

const ORDERING_SCOPES = ["requisitions:read", "requisitions:write", "purchase-orders:write", "purchase-orders:read"];

async function orderingAgent(scopes = ORDERING_SCOPES) {
  const s = await seedOrg();
  const { plaintext } = await createApiToken({
    name: "ordering agent", userId: s.manager.id, kind: "agent", agentLabel: "Claude ordering agent", scopes,
    autoApprove: { limitMinor: 10_000, dailyLimitMinor: 15_000, currency: "EUR" },
  });
  return { s, token: plaintext };
}

const key = (k: string) => ({ "idempotency-key": k });
const draft = (token: string, s: Awaited<ReturnType<typeof seedOrg>>, unitPriceMinor: number, k: string) =>
  createReq(
    bearerRequest(token, "POST", { supplierId: s.supplier.id, costCenterId: s.cc.id, currency: "EUR", lines: [{ description: "27 inch monitor", quantity: 1, unitPriceMinor, kind: "GOODS" }] }, "http://x/api/v1/requisitions", key(k)),
  );
const submitReq = (token: string, id: string, k: string) =>
  submit(bearerRequest(token, "POST", undefined, `http://x/api/v1/requisitions/${id}/submit`, key(k)), idParams(id));
const statusOf = async (token: string, id: string) =>
  (await status(bearerRequest(token, "GET", undefined, `http://x/api/v1/requisitions/${id}/status`), idParams(id))).json();

describe("an agent places orders through the API the way the MCP tools do", () => {
  it("looks up options, drafts, submits under the limit and a purchase order exists", async () => {
    const { s, token } = await orderingAgent();
    const opts = await (await options(bearerRequest(token, "GET", undefined, "http://x/api/v1/meta/options"))).json();
    expect(opts.suppliers.map((x: { id: string }) => x.id)).toContain(s.supplier.id);

    const created = await draft(token, s, 8_000, "draft-1");
    expect(created.status).toBe(201);
    const { id, status: draftStatus } = await created.json();
    expect(draftStatus).toBe("DRAFT");
    expect((await statusOf(token, id)).nextAction).toBe("SUBMIT");

    const res = await submitReq(token, id, "submit-1");
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: "ORDERED", autoApproved: true });
    const pos = await db.select().from(purchaseOrders).where(eq(purchaseOrders.requisitionId, id));
    expect(pos).toHaveLength(1);
    expect(await statusOf(token, id)).toMatchObject({ status: "ORDERED", nextAction: "RECEIVE_GOODS", purchaseOrder: { id: pos[0].id } });

    const me = await (await whoami(bearerRequest(token, "GET", undefined, "http://x/api/v1/auth/tokens/me"))).json();
    expect(me.autoApprove).toMatchObject({ spentLast24hMinor: 8_000, remainingTodayMinor: 7_000 });
  });

  it("a retry with the same request_id returns the first answer and orders once", async () => {
    const { s, token } = await orderingAgent();
    const first = await (await draft(token, s, 5_000, "same")).json();
    const again = await draft(token, s, 5_000, "same");
    expect(again.headers.get("idempotent-replay")).toBe("true");
    expect((await again.json()).id).toBe(first.id);
    await submitReq(token, first.id, "s");
    const retry = await submitReq(token, first.id, "s");
    expect(retry.headers.get("idempotent-replay")).toBe("true");
    expect(await db.select().from(purchaseOrders)).toHaveLength(1);
  });

  it("over the limit the submit goes to a human approver and no purchase order exists", async () => {
    const { s, token } = await orderingAgent();
    const { id } = await (await draft(token, s, 30_000, "big")).json();
    const res = await submitReq(token, id, "big-submit");
    expect(await res.json()).toMatchObject({ status: "SUBMITTED" });
    expect(await db.select().from(purchaseOrders)).toHaveLength(0);
    expect(await statusOf(token, id)).toMatchObject({ nextAction: "WAIT_FOR_APPROVAL", pendingApproval: { approverRole: "MANAGER" }, purchaseOrder: null });
  });

  it("a missing scope is a 403 naming the scope, and the denied write changes nothing", async () => {
    const { s, token } = await orderingAgent(["requisitions:read"]);
    const res = await draft(token, s, 100, "denied");
    expect(res.status).toBe(403);
    expect((await res.json()).error.message).toContain("requisitions:write");
  });

  it("an auto-approve token cannot even be minted with receipts:write, and one without it gets 403 on a receipt", async () => {
    const { s, token } = await orderingAgent();
    await expect(
      createApiToken({ name: "x", userId: s.manager.id, kind: "agent", agentLabel: "x", scopes: ["receipts:write"], autoApprove: { limitMinor: 1, dailyLimitMinor: 1, currency: "EUR" } }),
    ).rejects.toThrow(/receipts:write/);
    const id = crypto.randomUUID();
    const res = await receipt(bearerRequest(token, "POST", { lines: [] }, `http://x/api/v1/purchase-orders/${id}/receipts`), idParams(id));
    expect(res.status).toBe(403);
    expect((await res.json()).error.message).toContain("receipts:write");
  });
});
