import { describe, it, expect } from "vitest";
import { displayDetail, reasonLabel, refusalLabel } from "./audit-detail-display";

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
  // the text publicDetail writes for a stored row: jsonb key order, `approved: false` left out
  it("names the keys and the reason of a submit that went to a person", () => {
    const autoApproval = "reason: OVER_DAILY_LIMIT, currency: CZK, limitMinor: 500, dailyLimitMinor: 1000, spentTodayMinor: 900";
    const [[name, text]] = displayDetail({ autoApproval }, "EUR");
    expect(name).toBe("Auto-approval");
    expect(text).toContain("Reason: the total would take the last 24 hours over the daily limit");
    expect(text).toContain("Auto-approved in the last 24 hours: ");
    expect(text).not.toContain("€");
  });
  it("leaves a free-text reason of another payload as written", () => {
    expect(displayDetail({ reason: "BUDGET" })).toEqual([["Reason", "BUDGET"]]);
  });
  it("has a text for each reason and each refusal code, and keeps an unknown one", () => {
    for (const reason of ["CURRENCY_MISMATCH", "OVER_ORDER_LIMIT", "OVER_DAILY_LIMIT", "INVALID_INPUT", "NO_ORDER_SCOPE", "EARLIER_ROUND", "OWNER_MAY_NOT_ORDER", "BUDGET"]) {
      expect(reasonLabel(reason), reason).not.toBe(reason);
    }
    for (const code of ["SCOPE", "FORBIDDEN", "INVALID_STATE", "BUDGET_EXCEEDED", "VALIDATION", "NOT_FOUND", "RATE_LIMITED", "LICENSE_REQUIRED", "LLM_UNAVAILABLE", "UNAUTHENTICATED", "IDEMPOTENCY_RELEASED", "IDEMPOTENCY_UNCERTAIN", "IDEMPOTENCY_IN_PROGRESS", "IDEMPOTENCY_MISMATCH"]) {
      expect(refusalLabel(code), code).not.toBe(code);
    }
    expect(refusalLabel("SOMETHING_NEW")).toBe("SOMETHING_NEW");
    expect(reasonLabel("constructor")).toBe("constructor");
  });
});
