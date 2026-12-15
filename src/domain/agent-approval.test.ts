import { describe, it, expect } from "vitest";
import { decideAgentAutoApproval } from "./agent-approval";

const base = {
  totalMinor: 5_000, currency: "EUR", limitMinor: 10_000, dailyLimitMinor: 20_000,
  limitCurrency: "EUR", spentTodayMinor: 0,
};

describe("decideAgentAutoApproval", () => {
  it("approves under both limits", () => {
    expect(decideAgentAutoApproval(base)).toMatchObject({ autoApprove: true });
  });
  it("approves exactly at the per-order and daily limits", () => {
    expect(decideAgentAutoApproval({ ...base, totalMinor: 10_000, spentTodayMinor: 10_000 }).autoApprove).toBe(true);
  });
  it("refuses above the per-order limit", () => {
    expect(decideAgentAutoApproval({ ...base, totalMinor: 10_001 })).toMatchObject({ autoApprove: false, reason: "OVER_ORDER_LIMIT" });
  });
  it("refuses when the daily cap would be exceeded", () => {
    expect(decideAgentAutoApproval({ ...base, spentTodayMinor: 15_001 })).toMatchObject({ autoApprove: false, reason: "OVER_DAILY_LIMIT" });
  });
  it("refuses a different currency", () => {
    expect(decideAgentAutoApproval({ ...base, currency: "CZK" })).toMatchObject({ autoApprove: false, reason: "CURRENCY_MISMATCH" });
  });
  it("refuses when no limits are set", () => {
    expect(decideAgentAutoApproval({ ...base, limitMinor: null, dailyLimitMinor: null, limitCurrency: null }))
      .toMatchObject({ autoApprove: false, reason: "NOT_CONFIGURED" });
    expect(decideAgentAutoApproval({ ...base, dailyLimitMinor: null })).toMatchObject({ autoApprove: false, reason: "NOT_CONFIGURED" });
  });
  it.each([
    ["negative total", { totalMinor: -1 }],
    ["zero total", { totalMinor: 0 }],
    ["fractional total", { totalMinor: 1.5 }],
    ["NaN total", { totalMinor: NaN }],
    ["unsafe total", { totalMinor: Number.MAX_SAFE_INTEGER + 1 }],
    ["total above pg int", { totalMinor: 2_147_483_648, limitMinor: 2_147_483_647, dailyLimitMinor: 2_147_483_647 }],
    ["negative spent", { spentTodayMinor: -5 }],
    ["zero limit", { limitMinor: 0 }],
    ["daily below per-order", { dailyLimitMinor: 9_999 }],
    ["fractional limit", { limitMinor: 100.5 }],
  ])("fails closed on %s", (_n, patch) => {
    expect(decideAgentAutoApproval({ ...base, ...patch })).toMatchObject({ autoApprove: false, reason: "INVALID_INPUT" });
  });
});
