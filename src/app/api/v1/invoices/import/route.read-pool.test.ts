import { afterEach, describe, expect, it, vi } from "vitest";

const read = vi.fn();
vi.mock("@/lib/einvoice/read-pool", () => ({ readInWorker: (...args: unknown[]) => read(...args) }));
vi.mock("@/lib/api/helpers", async (actual) => ({
  ...(await actual<typeof import("@/lib/api/helpers")>()),
  getActor: async () => ({ id: "user-1", role: "FINANCE", token: null }),
}));

import { POST } from "./route";

const upload = () => {
  const form = new FormData();
  form.set("file", new File(["<Invoice/>"], "a.xml"));
  return new Request("http://localhost/api/v1/invoices/import", {
    method: "POST",
    headers: { "content-length": "300" },
    body: form,
  });
};

afterEach(() => vi.restoreAllMocks());

describe("import through the read pool", () => {
  it("answers 400 TIME_LIMIT when the read ran over the limit, under the caller's user id", async () => {
    read.mockResolvedValueOnce({ status: "limit" });
    const response = await POST(upload());
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: {
        code: "VALIDATION",
        message: "Reading the file took longer than the server allows.",
        details: { rule: "TIME_LIMIT" },
      },
    });
    expect(read).toHaveBeenCalledWith("user-1", expect.any(Uint8Array), "import");
  });

  it("answers 429 when the queue is full, with no extra header", async () => {
    read.mockResolvedValueOnce({ status: "busy" });
    const response = await POST(upload());
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBeNull();
    expect((await response.json()).error.code).toBe("RATE_LIMITED");
  });

  it("answers 500 with one log line that names the error class when the worker cannot start", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    read.mockRejectedValueOnce(new SyntaxError("a path of this machine"));
    const response = await POST(upload());
    expect(response.status).toBe(500);
    expect(log.mock.calls).toEqual([["E-invoice import failed", "SyntaxError"]]);
  });

  it("answers 500 and logs the name only when a reader threw something that is no refusal", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    read.mockResolvedValueOnce({ status: "done", value: { ok: false, kind: "ERROR", name: "RangeError" } });
    const response = await POST(upload());
    expect(response.status).toBe(500);
    expect(log.mock.calls).toEqual([["E-invoice import failed", "RangeError"]]);
  });
});
