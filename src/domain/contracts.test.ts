import { describe, expect, it } from "vitest";
import {
  DEFAULT_ALERT_DAYS,
  allowedTransitions,
  analyzeContract,
  canDelete,
  contractView,
  CONTRACT_PUBLIC_FIELDS,
  isInAttentionWindow,
  validateTerms,
  type ContractTerms,
} from "./contracts";

const base: ContractTerms = {
  status: "ACTIVE",
  startDate: "2026-01-01",
  endDate: "2026-12-31",
  noticePeriodDays: 30,
  autoRenew: false,
  renewalTermMonths: null,
};
const at = (today: string, patch: Partial<ContractTerms> = {}, alertDays = 60) =>
  analyzeContract({ ...base, ...patch }, today, alertDays);

describe("effective status", () => {
  it("passes DRAFT and TERMINATED through untouched", () => {
    expect(at("2030-01-01", { status: "DRAFT" }).effectiveStatus).toBe("DRAFT");
    expect(at("2030-01-01", { status: "TERMINATED" }).effectiveStatus).toBe("TERMINATED");
  });

  it("is ACTIVE until the alert window before the notice deadline opens", () => {
    // deadline 2026-12-01, window 60 days opens 2026-10-02
    expect(at("2026-10-01").effectiveStatus).toBe("ACTIVE");
    expect(at("2026-10-02").effectiveStatus).toBe("EXPIRING");
  });

  it("stays EXPIRING after the notice deadline until the end date, then EXPIRED", () => {
    expect(at("2026-12-01").effectiveStatus).toBe("EXPIRING");
    expect(at("2026-12-15").effectiveStatus).toBe("EXPIRING");
    expect(at("2026-12-31").effectiveStatus).toBe("EXPIRING");
    expect(at("2027-01-01").effectiveStatus).toBe("EXPIRED");
  });

  it("alerts off the end date when there is no notice period", () => {
    const t = (today: string) => at(today, { noticePeriodDays: null }).effectiveStatus;
    expect(t("2026-10-31")).toBe("ACTIVE");
    expect(t("2026-11-01")).toBe("EXPIRING");
  });

  it("honours a custom alert window", () => {
    expect(at("2026-11-20", {}, 10).effectiveStatus).toBe("ACTIVE");
    expect(at("2026-11-21", {}, 10).effectiveStatus).toBe("EXPIRING");
    expect(DEFAULT_ALERT_DAYS).toBe(60);
  });

  it("never expires an open-ended contract", () => {
    const a = at("2099-01-01", { endDate: null });
    expect(a.effectiveStatus).toBe("ACTIVE");
    expect(a.noticeDeadline).toBeNull();
    expect(a.currentEnd).toBeNull();
    expect(a.daysToDeadline).toBeNull();
  });
});

describe("notice deadline and days left", () => {
  it("is the end date minus the notice period, with leap day and year edges", () => {
    expect(at("2026-06-01").noticeDeadline).toBe("2026-12-01");
    expect(at("2028-01-01", { endDate: "2028-02-29", noticePeriodDays: 30 }).noticeDeadline).toBe("2028-01-30");
    expect(at("2026-01-01", { endDate: "2026-01-10", noticePeriodDays: 15 }).noticeDeadline).toBe("2025-12-26");
  });

  it("equals the end date for a zero notice period and is null without one", () => {
    expect(at("2026-06-01", { noticePeriodDays: 0 }).noticeDeadline).toBe("2026-12-31");
    expect(at("2026-06-01", { noticePeriodDays: null }).noticeDeadline).toBe("2026-12-31");
  });

  it("reports days to deadline and to end, negative once passed", () => {
    const a = at("2026-11-21");
    expect(a.daysToDeadline).toBe(10);
    expect(a.daysToEnd).toBe(40);
    expect(at("2026-12-11").daysToDeadline).toBe(-10);
  });
});

describe("auto-renew", () => {
  const auto = { autoRenew: true, renewalTermMonths: 12 };

  it("keeps the stored end while it is in the future and shows the next renewal end", () => {
    const a = at("2026-06-01", auto);
    expect(a.currentEnd).toBe("2026-12-31");
    expect(a.nextRenewalEnd).toBe("2027-12-31");
  });

  it("rolls the term forward after the end date instead of expiring", () => {
    const a = at("2027-03-15", auto);
    expect(a.effectiveStatus).toBe("ACTIVE");
    expect(a.currentEnd).toBe("2027-12-31");
    expect(a.noticeDeadline).toBe("2027-12-01");
    expect(a.nextRenewalEnd).toBe("2028-12-31");
  });

  it("rolls through several terms and flags the window of the running term", () => {
    expect(at("2029-11-15", auto).effectiveStatus).toBe("EXPIRING");
    expect(at("2029-11-15", auto).currentEnd).toBe("2029-12-31");
  });

  it("anchors on the stored end so month-end days do not drift", () => {
    const monthly = { autoRenew: true, renewalTermMonths: 1, endDate: "2026-01-31", noticePeriodDays: 0 };
    expect(at("2026-02-10", monthly).currentEnd).toBe("2026-02-28");
    expect(at("2026-03-01", monthly).currentEnd).toBe("2026-03-31");
    expect(at("2028-02-10", monthly).currentEnd).toBe("2028-02-29");
  });

  it("treats the end date itself as still the running term", () => {
    expect(at("2026-12-31", auto).currentEnd).toBe("2026-12-31");
    expect(at("2027-01-01", auto).currentEnd).toBe("2027-12-31");
  });

  it("does not roll a contract that is not auto-renewing", () => {
    expect(at("2027-03-15").nextRenewalEnd).toBeNull();
    expect(at("2027-03-15").currentEnd).toBe("2026-12-31");
  });
});

describe("attention window", () => {
  it("includes contracts whose deadline is within N days, even if already past", () => {
    expect(isInAttentionWindow(at("2026-11-21"), "2026-11-21", 10)).toBe(true);
    expect(isInAttentionWindow(at("2026-11-21"), "2026-11-21", 9)).toBe(false);
    expect(isInAttentionWindow(at("2026-12-15"), "2026-12-15", 0)).toBe(true);
  });

  it("excludes drafts, terminated, expired and open-ended contracts", () => {
    expect(isInAttentionWindow(at("2026-12-01", { status: "DRAFT" }), "2026-12-01", 365)).toBe(false);
    expect(isInAttentionWindow(at("2026-12-01", { status: "TERMINATED" }), "2026-12-01", 365)).toBe(false);
    expect(isInAttentionWindow(at("2027-02-01"), "2027-02-01", 365)).toBe(false);
    expect(isInAttentionWindow(at("2026-12-01", { endDate: null }), "2026-12-01", 365)).toBe(false);
  });
});

describe("manual transitions", () => {
  it("allows DRAFT to ACTIVE and ACTIVE to TERMINATED only", () => {
    expect(allowedTransitions("DRAFT")).toEqual(["ACTIVE"]);
    expect(allowedTransitions("ACTIVE")).toEqual(["TERMINATED"]);
    expect(allowedTransitions("TERMINATED")).toEqual([]);
  });

  it("allows deleting drafts only", () => {
    expect(canDelete("DRAFT")).toBe(true);
    expect(canDelete("ACTIVE")).toBe(false);
    expect(canDelete("TERMINATED")).toBe(false);
  });
});

describe("validateTerms", () => {
  it("accepts consistent terms", () => {
    expect(validateTerms(base)).toEqual([]);
  });

  it("rejects an end before the start", () => {
    expect(validateTerms({ ...base, endDate: "2025-12-31" })).toEqual(["endDate must not be before startDate"]);
  });

  it("requires a renewal term and an end date for auto-renew", () => {
    expect(validateTerms({ ...base, autoRenew: true })).toEqual(["renewalTermMonths is required when autoRenew is true"]);
    expect(validateTerms({ ...base, autoRenew: true, renewalTermMonths: 12, endDate: null })).toEqual([
      "endDate is required when autoRenew is true",
    ]);
  });

  it("rejects a renewal term without auto-renew and a non-positive term", () => {
    expect(validateTerms({ ...base, renewalTermMonths: 12 })).toEqual(["renewalTermMonths only applies when autoRenew is true"]);
    expect(validateTerms({ ...base, autoRenew: true, renewalTermMonths: 0 })).toEqual([
      "renewalTermMonths is required when autoRenew is true",
    ]);
  });
});

describe("contractView", () => {
  const contract = {
    ...Object.fromEntries(CONTRACT_PUBLIC_FIELDS.map((f) => [f, f])),
    ownerUserId: "owner",
    totalValueMinor: 5,
    currency: "EUR",
    notes: "n",
    terminationReason: "r",
    costCenterId: "cc",
  } as unknown as Record<(typeof CONTRACT_PUBLIC_FIELDS)[number], unknown> & Record<string, unknown>;

  it.each([
    [{ id: "x", role: "ADMIN" }],
    [{ id: "x", role: "FINANCE" }],
    [{ id: "owner", role: "REQUESTER" }],
  ])("returns everything for %j", (actor) => {
    expect(contractView(actor, contract)).toEqual({ ...contract, restricted: false });
  });

  it.each([[{ id: "x", role: "REQUESTER" }], [{ id: "x", role: "MANAGER" }]])("keeps the public fields only for %j", (actor) => {
    const view = contractView(actor, contract);
    expect(Object.keys(view).sort()).toEqual([...CONTRACT_PUBLIC_FIELDS, "restricted"].sort());
    expect(view.restricted).toBe(true);
  });
});
