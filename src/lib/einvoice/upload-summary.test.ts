import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const read = vi.fn();
vi.mock("@/lib/einvoice/read-pool", () => ({ readInWorker: (...args: unknown[]) => read(...args) }));

import { summariseEInvoiceUpload } from "@/lib/services/einvoice-check";

const xml = new Uint8Array(readFileSync(path.join(__dirname, "__fixtures__/ubl-invoice.xml")));

afterEach(() => {
  vi.restoreAllMocks();
  read.mockReset();
});

describe("summariseEInvoiceUpload", () => {
  it("returns what the pool read, under the uploader's user id", async () => {
    read.mockResolvedValueOnce({ status: "done", value: { v: 1 } });
    expect(await summariseEInvoiceUpload("user-1", xml)).toEqual({ v: 1 });
    expect(read).toHaveBeenCalledWith("user-1", xml, "summary");
  });

  it.each(["limit", "busy"])("returns null and does not throw when the pool answers %s", async (status) => {
    read.mockResolvedValueOnce({ status });
    expect(await summariseEInvoiceUpload("user-1", xml)).toBeNull();
  });

  it("returns null and logs the error class when the worker cannot start", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    read.mockRejectedValueOnce(new SyntaxError("a path of this machine"));
    expect(await summariseEInvoiceUpload("user-1", xml)).toBeNull();
    expect(log.mock.calls).toEqual([["E-invoice check failed", "SyntaxError"]]);
  });

  it("does not queue a file that is neither XML nor PDF", async () => {
    expect(await summariseEInvoiceUpload("user-1", new Uint8Array([0x89, 0x50, 0x4e, 0x47]))).toBeNull();
    expect(read).not.toHaveBeenCalled();
  });
});
