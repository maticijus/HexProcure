import { describe, it, expect } from "vitest";
import { displayDetail } from "./audit-detail-display";

describe("displayDetail", () => {
  it("writes Minor keys as money when a currency is known", () => {
    expect(displayDetail({ totalMinor: "82500", currency: "EUR" })).toContainEqual(["Total", "€825.00"]);
  });
  it("uses the currency inside a nested value and drops it from the text", () => {
    expect(displayDetail({ autoApprove: "currency: EUR, limitMinor: 50000, dailyLimitMinor: 100000" })).toEqual([["autoApprove", "Limit: €500.00, Daily limit: €1,000.00"]]);
  });
  it("shows a plain number without Minor when no currency is known", () => {
    expect(displayDetail({ limitMinor: "50000" })).toEqual([["Limit", "50000"]]);
  });
  it("names common keys and keeps the raw key otherwise", () => {
    expect(displayDetail({ supplierId: "Harbor Rope Co", validUntil: "2027-12-31", somethingNew: "x" })).toEqual([["Supplier", "Harbor Rope Co"], ["Valid until", "2027-12-31"], ["somethingNew", "x"]]);
  });
  it("falls back to the entity currency when the row carries none", () => {
    expect(displayDetail({ totalMinor: "82500" }, "EUR")).toEqual([["Total", "€825.00"]]);
    expect(displayDetail({ totalMinor: "82500", currency: "CZK" }, "EUR")[0][1]).not.toContain("€");
  });
});
