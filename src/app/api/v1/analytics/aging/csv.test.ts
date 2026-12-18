import { describe, expect, it } from "vitest";
import { ageOpenItems } from "@/domain/payables";
import { agingToCsv, minorToDecimal } from "./csv";

const one = (supplierName: string) =>
  ageOpenItems([{ currency: "EUR", supplierId: "1", supplierName, dueDate: null, openMinor: 100, taxKnown: true }], "2026-12-18");

describe("aging CSV", () => {
  it("a supplier name that starts with a formula character is neutralised in the CSV", () => {
    for (const name of ["=SUM(A1)", "+1", "-2", "@x", "\tx", "\rx"]) {
      const cell = agingToCsv(one(name)).split("\n")[1].split(",")[1];
      expect(cell.replace(/^"/, "").startsWith("'")).toBe(true);
    }
  });

  it("quotes a supplier name with a comma or quote", () => {
    expect(agingToCsv(one('A, "B"')).split("\n")[1]).toContain('"A, ""B"""');
  });

  it("CSV amounts come from minor units without a float", () => {
    expect(minorToDecimal(5, "EUR")).toBe("0.05");
    expect(minorToDecimal(123_456, "EUR")).toBe("1234.56");
    expect(minorToDecimal(1_234, "JPY")).toBe("1234");
    expect(minorToDecimal(1_234, "KWD")).toBe("1.234");
    expect(minorToDecimal(Number.MAX_SAFE_INTEGER, "EUR")).toBe("90071992547409.91");
    expect(minorToDecimal(-5, "EUR")).toBe("-0.05");
  });
});
