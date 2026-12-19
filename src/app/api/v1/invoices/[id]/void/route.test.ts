import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const { voidCreditNote, getActor } = vi.hoisted(() => ({ voidCreditNote: vi.fn(), getActor: vi.fn() }));
vi.mock("@/lib/services/p2p/credit-notes", async (orig) => ({ ...(await orig<object>()), voidCreditNote }));
vi.mock("@/lib/api/helpers", async (orig) => ({ ...(await orig<object>()), getActor }));

import { POST } from "./route";
import { DomainError } from "@/lib/services/p2p/shared";

const ID = "7d6a3e1e-5c1b-4a43-9a0e-5b3b6a8f4c11";
const call = (body: unknown) =>
  POST(new Request("http://x/api/v1/invoices/x/void", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }), {
    params: Promise.resolve({ id: ID }),
  });

beforeEach(() => {
  voidCreditNote.mockReset();
  getActor.mockReset().mockResolvedValue({ id: "u1" });
});
afterAll(() => vi.restoreAllMocks());

describe("POST /api/v1/invoices/:id/void", () => {
  it("passes id, reason and actor to the service and answers 200", async () => {
    voidCreditNote.mockResolvedValue({ status: "VOIDED" });
    const res = await call({ reason: "entered twice" });
    expect(res.status).toBe(200);
    expect(voidCreditNote).toHaveBeenCalledWith(ID, { reason: "entered twice" }, "u1");
  });

  it.each([
    ["FORBIDDEN", 403],
    ["VALIDATION", 400],
    ["INVALID_STATE", 409],
    ["BUDGET_EXCEEDED", 422],
    ["NOT_FOUND", 404],
  ] as const)("maps %s to %s", async (code, status) => {
    voidCreditNote.mockRejectedValue(new DomainError(code, "no"));
    expect((await call({ reason: "x" })).status).toBe(status);
  });

  it("a body without reason reaches the service as an empty reason", async () => {
    voidCreditNote.mockResolvedValue({ status: "VOIDED" });
    await call({});
    expect(voidCreditNote).toHaveBeenCalledWith(ID, { reason: undefined }, "u1");
  });
});
