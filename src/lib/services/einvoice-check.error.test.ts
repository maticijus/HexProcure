import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/domain/en16931/evaluate", () => ({
  validateEn16931: () => {
    throw new RangeError("secret value from a file");
  },
}));

import { readFileSync } from "node:fs";
import path from "node:path";
import { summariseEInvoice } from "./einvoice-check";

afterEach(() => vi.restoreAllMocks());

describe("summariseEInvoice on an error that is no refusal", () => {
  it("logs the error name only and returns null", () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const bytes = new Uint8Array(readFileSync(path.join(__dirname, "../einvoice/__fixtures__/ubl-invoice.xml")));
    expect(summariseEInvoice(bytes)).toBeNull();
    expect(log).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(log.mock.calls)).toContain("RangeError");
    expect(JSON.stringify(log.mock.calls)).not.toContain("secret");
  });
});
