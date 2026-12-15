import { describe, it, expect } from "vitest";
import {
  awardBlocker,
  canEditLines,
  canReceiveQuotes,
  canTransition,
  compareQuotes,
  MAX_TOTAL_MINOR,
  missingLineIds,
  quoteTotalMinor,
  replaceBlocker,
  totalWithinLimit,
  type ComparisonQuote,
} from "./sourcing";

const lines = [
  { id: "l1", quantity: 2 },
  { id: "l2", quantity: 10 },
];

function quote(id: string, prices: Record<string, number>, extra: Partial<ComparisonQuote> = {}): ComparisonQuote {
  return { id, supplierId: `s-${id}`, status: "RECEIVED", validUntil: null, prices, ...extra };
}

describe("rfq status machine", () => {
  it("walks DRAFT to SENT to CLOSED to AWARDED", () => {
    expect(canTransition("DRAFT", "SENT")).toBe(true);
    expect(canTransition("SENT", "CLOSED")).toBe(true);
    expect(canTransition("CLOSED", "AWARDED")).toBe(true);
    expect(canTransition("SENT", "AWARDED")).toBe(true);
  });

  it("cancels from DRAFT, SENT and CLOSED only", () => {
    for (const from of ["DRAFT", "SENT", "CLOSED"] as const) expect(canTransition(from, "CANCELLED")).toBe(true);
    expect(canTransition("AWARDED", "CANCELLED")).toBe(false);
    expect(canTransition("CANCELLED", "CANCELLED")).toBe(false);
  });

  it("does not go backwards or skip send", () => {
    expect(canTransition("SENT", "DRAFT")).toBe(false);
    expect(canTransition("DRAFT", "CLOSED")).toBe(false);
    expect(canTransition("DRAFT", "AWARDED")).toBe(false);
    expect(canTransition("AWARDED", "SENT")).toBe(false);
  });

  it("edits lines in DRAFT only and takes quotes in SENT only", () => {
    expect(canEditLines("DRAFT")).toBe(true);
    expect(canEditLines("SENT")).toBe(false);
    expect(canReceiveQuotes("SENT")).toBe(true);
    expect(canReceiveQuotes("DRAFT")).toBe(false);
    expect(canReceiveQuotes("CLOSED")).toBe(false);
  });
});

describe("quote completeness and totals", () => {
  it("lists the rfq lines a quote does not price", () => {
    expect(missingLineIds(lines, { l1: 100 })).toEqual(["l2"]);
    expect(missingLineIds(lines, { l1: 100, l2: 0 })).toEqual([]);
  });

  it("totals in minor units without float drift", () => {
    expect(quoteTotalMinor(lines, { l1: 1999, l2: 1 }, "EUR")).toBe(2 * 1999 + 10);
    expect(quoteTotalMinor(lines, { l1: 10, l2: 3 }, "EUR")).toBe(50);
  });

  it("has no total for an incomplete quote", () => {
    expect(quoteTotalMinor(lines, { l1: 5 }, "EUR")).toBeNull();
  });
});

describe("compareQuotes", () => {
  const today = "2026-12-04";

  it("flags the lowest total and the lowest price per line", () => {
    const result = compareQuotes(lines, [
      quote("a", { l1: 100, l2: 50 }),
      quote("b", { l1: 90, l2: 60 }),
      quote("c", { l1: 120, l2: 40 }),
    ], "EUR", today);
    const byId = Object.fromEntries(result.map((c) => [c.quoteId, c]));
    expect(byId.a.totalMinor).toBe(700);
    expect(byId.b.totalMinor).toBe(780);
    expect(byId.c.totalMinor).toBe(640);
    expect(result.filter((c) => c.lowestTotal).map((c) => c.quoteId)).toEqual(["c"]);
    expect(byId.b.lowestLines).toEqual(["l1"]);
    expect(byId.c.lowestLines).toEqual(["l2"]);
    expect(byId.a.lowestLines).toEqual([]);
  });

  it("flags every quote on a tie", () => {
    const result = compareQuotes(lines, [quote("a", { l1: 1, l2: 1 }), quote("b", { l1: 1, l2: 1 })], "EUR", today);
    expect(result.every((c) => c.lowestTotal)).toBe(true);
  });

  it("lists an incomplete quote but never flags it as best", () => {
    const result = compareQuotes(lines, [quote("a", { l1: 1 }), quote("b", { l1: 5, l2: 5 })], "EUR", today);
    const a = result.find((c) => c.quoteId === "a")!;
    expect(a.complete).toBe(false);
    expect(a.totalMinor).toBeNull();
    expect(a.lowestTotal).toBe(false);
    expect(a.lowestLines).toEqual([]);
    expect(result.find((c) => c.quoteId === "b")!.lowestLines).toEqual(["l1", "l2"]);
  });

  it("lists a withdrawn quote but never flags it as best", () => {
    const result = compareQuotes(lines, [quote("a", { l1: 1, l2: 1 }, { status: "WITHDRAWN" }), quote("b", { l1: 5, l2: 5 })], "EUR", today);
    expect(result.find((c) => c.quoteId === "a")!.lowestTotal).toBe(false);
    expect(result.find((c) => c.quoteId === "b")!.lowestTotal).toBe(true);
  });

  it("flags an expired quote and does not rank it best", () => {
    const result = compareQuotes(lines, [
      quote("a", { l1: 1, l2: 1 }, { validUntil: "2026-12-03" }),
      quote("b", { l1: 5, l2: 5 }, { validUntil: "2026-12-04" }),
    ], "EUR", today);
    expect(result.find((c) => c.quoteId === "a")!.expired).toBe(true);
    expect(result.find((c) => c.quoteId === "a")!.lowestTotal).toBe(false);
    expect(result.find((c) => c.quoteId === "b")!.expired).toBe(false);
    expect(result.find((c) => c.quoteId === "b")!.lowestTotal).toBe(true);
  });

  it("flags nothing when no quote qualifies", () => {
    expect(compareQuotes(lines, [quote("a", { l1: 1 })], "EUR", today)[0].lowestTotal).toBe(false);
    expect(compareQuotes(lines, [], "EUR", today)).toEqual([]);
  });
});

describe("awardBlocker", () => {
  const complete = { status: "RECEIVED" as const, complete: true };

  it("allows a complete received quote on a SENT or CLOSED rfq", () => {
    expect(awardBlocker("SENT", complete)).toBeNull();
    expect(awardBlocker("CLOSED", complete)).toBeNull();
  });

  it("blocks other rfq states", () => {
    for (const status of ["DRAFT", "AWARDED", "CANCELLED"] as const) {
      expect(awardBlocker(status, complete)).toMatch(new RegExp(status));
    }
  });

  it("blocks a missing, withdrawn or incomplete quote", () => {
    expect(awardBlocker("SENT", undefined)).toMatch(/not found/i);
    expect(awardBlocker("SENT", { status: "WITHDRAWN", complete: true })).toMatch(/withdrawn/i);
    expect(awardBlocker("SENT", { status: "RECEIVED", complete: false })).toMatch(/every line/i);
  });
});

describe("awardBlocker with expiry", () => {
  const expired = { status: "RECEIVED" as const, complete: true, validUntil: "2026-12-03" };
  const today = "2026-12-04";

  it("refuses an expired quote unless the award is confirmed", () => {
    expect(awardBlocker("SENT", expired, { today })).toMatch(/expired.*2026-12-03/i);
    expect(awardBlocker("SENT", expired, { today, confirmExpired: true })).toBeNull();
  });

  it("does not treat the last valid day or an open-ended quote as expired", () => {
    expect(awardBlocker("SENT", { ...expired, validUntil: "2026-12-04" }, { today })).toBeNull();
    expect(awardBlocker("SENT", { ...expired, validUntil: null }, { today })).toBeNull();
  });

  it("confirming never overrides the other blockers", () => {
    expect(awardBlocker("SENT", { ...expired, complete: false }, { today, confirmExpired: true })).toMatch(/every line/i);
    expect(awardBlocker("AWARDED", expired, { today, confirmExpired: true })).toMatch(/AWARDED/);
  });
});

describe("totalWithinLimit", () => {
  it("accepts totals up to the Postgres integer max and rejects above", () => {
    expect(MAX_TOTAL_MINOR).toBe(2_147_483_647);
    expect(totalWithinLimit([{ quantity: 1, unitPriceMinor: MAX_TOTAL_MINOR }])).toBe(true);
    expect(totalWithinLimit([{ quantity: 1, unitPriceMinor: MAX_TOTAL_MINOR }, { quantity: 1, unitPriceMinor: 1 }])).toBe(false);
    expect(totalWithinLimit([{ quantity: 100_000, unitPriceMinor: 30_000 }])).toBe(false);
    expect(totalWithinLimit([])).toBe(true);
  });
});

describe("replaceBlocker", () => {
  const today = "2026-12-04";
  const agent = { today, byToken: true };
  const own = { status: "RECEIVED" as const, enteredByAgent: true };

  it("lets a person replace any quote", () => {
    expect(replaceBlocker({ validUntil: "2026-01-01", ...own }, { validUntil: null }, { today, byToken: false })).toBeNull();
    expect(replaceBlocker({ validUntil: "2026-12-10", ...own }, { validUntil: "2027-01-01" }, { today, byToken: false })).toBeNull();
  });

  it("lets an agent create a quote and re-record one without widening it", () => {
    expect(replaceBlocker(undefined, { validUntil: null }, agent)).toBeNull();
    expect(replaceBlocker({ validUntil: "2026-12-10", ...own }, { validUntil: "2026-12-10", ...own }, agent)).toBeNull();
    expect(replaceBlocker({ validUntil: "2026-12-10", ...own }, { validUntil: "2026-12-05" }, agent)).toBeNull();
    expect(replaceBlocker({ validUntil: null, ...own }, { validUntil: "2026-12-05" }, agent)).toBeNull();
    expect(replaceBlocker({ validUntil: null, ...own }, { validUntil: null }, agent)).toBeNull();
  });

  it("stops an agent replacing an expired quote", () => {
    expect(replaceBlocker({ validUntil: "2026-12-03", ...own }, { validUntil: "2026-12-03" }, agent)).toMatch(/expired/i);
  });

  it("stops an agent moving validity later or clearing it", () => {
    expect(replaceBlocker({ validUntil: "2026-12-10", ...own }, { validUntil: "2026-12-11" }, agent)).toMatch(/person/i);
    expect(replaceBlocker({ validUntil: "2026-12-10", ...own }, { validUntil: null }, agent)).toMatch(/person/i);
  });

  it("stops an agent replacing a withdrawn quote or one a person entered", () => {
    const base = { validUntil: null, status: "RECEIVED" as const, enteredByAgent: false };
    expect(replaceBlocker({ ...base, enteredByAgent: true, status: "WITHDRAWN" }, { validUntil: null }, agent)).toMatch(/withdrawn/i);
    expect(replaceBlocker(base, { validUntil: null }, agent)).toMatch(/person/i);
    expect(replaceBlocker(base, { validUntil: null }, { today, byToken: false })).toBeNull();
  });
});
