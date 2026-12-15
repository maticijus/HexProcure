import { describe, it, expect } from "vitest";
import { publicDetail } from "./audit-log";

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";

describe("publicDetail", () => {
  it("shows the name behind an id key and drops an id it cannot name", () => {
    const names = new Map([[A, "Harbor Rope Co"]]);
    expect(publicDetail({ supplierId: A, quoteId: B, count: 5 }, names)).toEqual({ supplierId: "Harbor Rope Co", count: "5" });
  });

  it("writes nested objects and lists as key: value pairs, never raw JSON", () => {
    const text = publicDetail({ autoApprove: { currency: "EUR", limitMinor: 50000 }, scopes: ["a:read", "b:write"] });
    expect(text.autoApprove).toBe("currency: EUR, limitMinor: 50000");
    expect(text.scopes).toBe("a:read, b:write");
    expect(Object.values(text).join(" ")).not.toContain("{");
  });

  it("leaves ids out of nested objects too", () => {
    const text = publicDetail({ exceptions: [{ type: "PRICE_MISMATCH", poLineId: A, figures: { actual: 9900, expected: 8900 } }] });
    expect(text.exceptions).toBe("type: PRICE_MISMATCH, figures: actual: 9900, expected: 8900");
  });

  it("cuts long text at a separator and adds an ellipsis, never mid-word", () => {
    const long = Array.from({ length: 40 }, (_, i) => `scope${i}:write`).join(", ");
    const out = publicDetail({ scopes: long }).scopes;
    expect(out.endsWith("…")).toBe(true);
    expect(out.length).toBeLessThanOrEqual(121);
    expect(out.slice(0, -1)).toMatch(/scope\d+:write$/);
  });
});

describe("publicDetail omits empty values", () => {
  it("leaves out null and false values, top level and nested, and keeps raw keys", () => {
    const out = publicDetail({ replaced: false, previousValidUntil: null, validUntil: "2027-12-31", limitMinor: 500, nested: { a: null, b: false, c: 1 } });
    expect(out).toEqual({ validUntil: "2027-12-31", limitMinor: "500", nested: "c: 1" });
  });
});
