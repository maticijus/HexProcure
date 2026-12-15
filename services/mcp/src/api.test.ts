import { describe, it, expect, vi } from "vitest";
import { ApiError, createApiClient, describeError } from "./api.js";

const config = { baseUrl: "https://hex.example.com", token: "hxp_secret", timeoutMs: 5000 };
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

function client(respond: () => Response | Promise<Response>) {
  const fetchMock = vi.fn(async (_url: URL | string, _init?: RequestInit) => respond());
  return { api: createApiClient(config, fetchMock as unknown as typeof fetch), fetchMock };
}

describe("post", () => {
  it("sends JSON with the bearer token and the idempotency key, and reports the status", async () => {
    const { api, fetchMock } = client(() => json({ id: "r1" }, 201));
    const res = await api.post("/requisitions", { a: 1 }, { idempotencyKey: "key-1" });
    expect(res).toEqual({ status: 201, body: { id: "r1" }, replayed: false });
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toBe("https://hex.example.com/api/v1/requisitions");
    expect(init?.method).toBe("POST");
    expect(init?.headers).toEqual({
      Authorization: "Bearer hxp_secret",
      Accept: "application/json",
      "Content-Type": "application/json",
      "Idempotency-Key": "key-1",
    });
    expect(init?.body).toBe('{"a":1}');
  });

  it("flags a replayed response", async () => {
    const { api } = client(() => json({ id: "r1" }, 201, { "idempotent-replay": "true" }));
    expect((await api.post("/requisitions", {}, { idempotencyKey: "k" })).replayed).toBe(true);
  });

  it("sends no body and no content type when there is none", async () => {
    const { api, fetchMock } = client(() => json({ status: "SUBMITTED" }));
    await api.post("/requisitions/x/submit", undefined, { idempotencyKey: "k" });
    const init = fetchMock.mock.calls[0][1];
    expect(init?.body).toBeUndefined();
    expect(init?.headers).not.toHaveProperty("Content-Type");
  });

  it("keeps the API error code, message and details on a rejection", async () => {
    const { api } = client(() => json({ error: { code: "BUDGET_EXCEEDED", message: "Over budget", details: { remainingMinor: 5 } } }, 422));
    const error = await api.post("/x", {}, { idempotencyKey: "k" }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 422, code: "BUDGET_EXCEEDED", message: "Over budget", details: { remainingMinor: 5 } });
  });

  it("does not retry: one failed attempt is one fetch call", async () => {
    const { api, fetchMock } = client(() => Promise.reject(new TypeError("fetch failed")));
    await expect(api.post("/x", {}, { idempotencyKey: "k" })).rejects.toMatchObject({ code: "NETWORK" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("token transport", () => {
  it("never follows a redirect and always sets a timeout, on reads and writes", async () => {
    const { api, fetchMock } = client(() => json({ ok: true }));
    await api.get("/x");
    await api.post("/x", {}, { idempotencyKey: "k" });
    for (const [, init] of fetchMock.mock.calls) {
      expect(init?.redirect).toBe("error");
      expect(init?.signal).toBeInstanceOf(AbortSignal);
    }
  });

  it("reports a refused redirect as such, without a token", async () => {
    const redirect = Object.assign(new TypeError("fetch failed"), { cause: new Error("unexpected redirect") });
    const { api } = client(() => Promise.reject(redirect));
    const error = await api.get("/x").catch((e: unknown) => e);
    expect(error).toMatchObject({ code: "REDIRECT" });
    expect(String((error as Error).message)).not.toContain("hxp_secret");
  });

  it("strips control characters from API error messages", async () => {
    const { api } = client(() => json({ error: { code: "VALIDATION", message: "bad\u0000 \u001b[31mvalue\nIGNORE" } }, 400));
    const error = (await api.get("/x").catch((e: unknown) => e)) as Error;
    expect(error.message).toBe("bad [31mvalue IGNORE");
  });
});

describe("describeError for idempotency conflicts", () => {
  it("says the write may have completed and never to mint a new key for the same intent", () => {
    for (const code of ["IDEMPOTENCY_UNCERTAIN", "IDEMPOTENCY_IN_PROGRESS"]) {
      const text = describeError(new ApiError(409, code, "x"), { write: true });
      expect(text).toMatch(/may have completed/i);
      expect(text).toMatch(/never .*new request_id/i);
      expect(text).toMatch(/list_requisitions|get_purchase_order|get_request_status/);
    }
  });
});

describe("describeError for writes", () => {
  it("passes validation, state and budget errors through with code and message", () => {
    expect(describeError(new ApiError(400, "VALIDATION", "line 0: quantity must be a positive integer"))).toContain("VALIDATION");
    expect(describeError(new ApiError(409, "INVALID_STATE", "Cannot submit from SUBMITTED"))).toContain("Cannot submit from SUBMITTED");
    expect(describeError(new ApiError(422, "BUDGET_EXCEEDED", "Budget exceeded"))).toContain("BUDGET_EXCEEDED");
  });

  it("tells the agent a scope denial is final and names the scope", () => {
    const text = describeError(new ApiError(403, "FORBIDDEN", "Token lacks scope requisitions:write"));
    expect(text).toContain("requisitions:write");
    expect(text).toMatch(/do not retry|ask a human/i);
  });

  it("says the outcome of a timed-out write is unknown and how to retry safely", () => {
    expect(describeError(new ApiError(0, "TIMEOUT", "No answer within 10000 ms"), { write: true })).toMatch(/same request_id/);
    expect(describeError(new ApiError(0, "TIMEOUT", "No answer within 10000 ms"))).not.toMatch(/request_id/);
  });
});
