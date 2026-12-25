import { describe, it, expect } from "vitest";
import { formatMoney } from "@/lib/format";
import { displayDetail, reasonLabel, refusalLabel, tokenStateLabel } from "./audit-detail-display";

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

const limits = "reason: OVER_ORDER_LIMIT, currency: EUR, limitMinor: 500, dailyLimitMinor: 1000, spentTodayMinor: 0";
const totalOf = (detail: Record<string, string>, currency?: string | null) => displayDetail(detail, currency).find(([name]) => name === "Total")?.[1];

describe("displayDetail total", () => {
  it("is in the currency of the record, the limits in theirs", () => {
    const shown = displayDetail({ total: "2000", autoApproval: limits.replace("OVER_ORDER_LIMIT", "CURRENCY_MISMATCH") }, "CZK");
    expect(shown[0]).toEqual(["Total", formatMoney(2000, "CZK")]);
    expect(shown[1][1]).toContain("Limit: €5.00");
    expect(shown[1][1]).not.toMatch(/currency: |EUR/i);
  });
  it("is money next to the limit it went over", () => {
    expect(totalOf({ total: "60000", autoApproval: limits }, "EUR")).toBe("€600.00");
  });
  it("is money on a purchase order row", () => {
    expect(totalOf({ total: "4100" }, "EUR")).toBe("€41.00");
  });
  it("stays a plain number without a record currency, also when the limits have one", () => {
    expect(totalOf({ total: "2000" }, null)).toBe("2000");
    expect(totalOf({ total: "2000", autoApproval: limits })).toBe("2000");
    expect(totalOf({ total: "2000", currency: "EUR" })).toBe("2000");
  });
  it("leaves a person's own text that holds the word total", () => {
    expect(displayDetail({ reason: "total: 5000 is wrong" }, "EUR")).toEqual([["Reason", "Total: 5000 is wrong"]]);
  });
});

describe("displayDetail labels", () => {
  it("names the line count and the currency", () => {
    expect(displayDetail({ lineCount: "1", currency: "EUR" })).toEqual([["Lines", "1"], ["Currency", "EUR"]]);
  });
  it("still drops a nested currency that the amounts already show", () => {
    const [[, text]] = displayDetail({ autoApprove: "limitMinor: 500, currency: EUR, dailyLimitMinor: 1000" });
    expect(text).toBe("Limit: €5.00, Daily limit: €10.00");
  });
  it("names a nested currency that no amount shows", () => {
    expect(displayDetail({ terms: "currency: EUR" })).toEqual([["terms", "Currency: EUR"]]);
  });
});

describe("tokenStateLabel", () => {
  const past = new Date(Date.now() - 1000);
  const future = new Date(Date.now() + 60_000);
  it("says revoked before expired, and active otherwise", () => {
    expect(tokenStateLabel({ revokedAt: null, expiresAt: null })).toBe("Active");
    expect(tokenStateLabel({ revokedAt: null, expiresAt: future })).toBe("Active");
    expect(tokenStateLabel({ revokedAt: null, expiresAt: past })).toBe("Expired");
    expect(tokenStateLabel({ revokedAt: past, expiresAt: past })).toBe("Revoked");
  });
});
