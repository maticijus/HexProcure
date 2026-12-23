import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TAX_CATEGORY_CODES as PLATFORM_TAX_CATEGORY_CODES } from "@/domain/einvoice";
import { CURRENCIES, TAX_CATEGORY_CODES } from "./lists";

afterEach(() => {
  vi.restoreAllMocks();
  vi.resetModules();
});

describe("currency list of the code rules", () => {
  it("holds 177 codes: 162 of Node 22 and 21 written by hand, less six withdrawn ones", () => {
    expect(CURRENCIES.size).toBe(177);
    for (const code of ["ANG", "BGN", "CUC", "HRK", "SLL", "ZWL", "CNH"]) expect(CURRENCIES.has(code), code).toBe(false);
    for (const code of ["EUR", "CZK", "SLE", "XCG", "ZWG", "VED", "XXX"]) expect(CURRENCIES.has(code), code).toBe(true);
  });

  it("is exactly the list written on 2026-12-23: one replaced code changes the hash", () => {
    const sorted = [...CURRENCIES].sort().join(" ");
    expect(createHash("sha256").update(sorted).digest("hex")).toBe("38207c4c95420217cb32307ea0715d5075ada980b7d99fdd30f5d785425ec920");
  });

  it("does not follow the currency data of the runtime", async () => {
    vi.spyOn(Intl, "supportedValuesOf").mockReturnValue(["QQQ"]);
    vi.resetModules();
    const fresh = await import("./lists");
    expect(fresh.CURRENCIES.has("QQQ")).toBe(false);
    expect(fresh.CURRENCIES.size).toBe(177);
  });
});

it("has one definition of the tax category codes", () => {
  expect(TAX_CATEGORY_CODES).toBe(PLATFORM_TAX_CATEGORY_CODES);
});
