import { describe, it, expect } from "vitest";
import { testIban } from "@/lib/testing/iban";
import { isValidIban, maskIban, normalizeIban } from "./iban";

const IBAN = testIban("DE", "000000000000000001");

describe("iban", () => {
  it("accepts an IBAN with correct check digits, with spaces and in lower case", () => {
    expect(isValidIban(IBAN)).toBe(true);
    expect(isValidIban(IBAN.replace(/(.{4})/g, "$1 "))).toBe(true);
    expect(isValidIban(IBAN.toLowerCase())).toBe(true);
    expect(normalizeIban(` ${IBAN.slice(0, 4).toLowerCase()} ${IBAN.slice(4)} `)).toBe(IBAN);
  });

  it("refuses wrong check digits", () => {
    const wrong = IBAN.slice(0, 2) + (IBAN.slice(2, 4) === "00" ? "01" : "00") + IBAN.slice(4);
    expect(isValidIban(wrong)).toBe(false);
    expect(isValidIban(IBAN.slice(0, -1) + "2")).toBe(false);
  });

  it("refuses a wrong shape", () => {
    for (const bad of ["", "DE", "1234567890123456", "DE89", `${IBAN}${"0".repeat(40)}`, `${IBAN}-`, "de!!000000000000000001"]) {
      expect(isValidIban(bad)).toBe(false);
    }
  });

  it("checks an IBAN of 34 characters without a float", () => {
    const long = testIban("GB", "0".repeat(30));
    expect(long).toHaveLength(34);
    expect(isValidIban(long)).toBe(true);
    expect(isValidIban(long.slice(0, -1) + "1")).toBe(false);
  });

  it("masks an IBAN to its last four characters", () => {
    expect(maskIban(IBAN)).toBe(`****${IBAN.slice(-4)}`);
    expect(maskIban(IBAN)).not.toContain(IBAN.slice(0, 8));
  });
});
