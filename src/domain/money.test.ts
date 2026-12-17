import { describe, it, expect } from "vitest";
import { Money, parseMajorAmount } from "./money";

describe("Money construction", () => {
  it("creates money from minor units", () => {
    expect(Money.of(1050, "EUR").amount).toBe(1050);
  });

  it("rejects fractional minor units", () => {
    expect(() => Money.of(10.5, "EUR")).toThrow(/whole minor units/);
  });

  it("rejects NaN and Infinity", () => {
    expect(() => Money.of(NaN, "EUR")).toThrow();
    expect(() => Money.of(Infinity, "EUR")).toThrow();
  });

  it("rejects non-ISO-looking currency codes", () => {
    expect(() => Money.of(100, "euro")).toThrow(/3-letter/);
    expect(() => Money.of(100, "EURO")).toThrow(/3-letter/);
  });

  it("normalizes currency code to uppercase", () => {
    expect(Money.of(100, "eur").currency).toBe("EUR");
  });
});

describe("Money arithmetic", () => {
  it("adds same-currency amounts", () => {
    expect(Money.of(100, "USD").add(Money.of(250, "USD")).amount).toBe(350);
  });

  it("rejects adding different currencies", () => {
    expect(() => Money.of(100, "USD").add(Money.of(100, "EUR"))).toThrow(
      /currency mismatch/i,
    );
  });

  it("subtracts leaving zero", () => {
    expect(Money.of(500, "USD").subtract(Money.of(500, "USD")).amount).toBe(0);
  });

  it("rejects results below zero by default", () => {
    expect(() => Money.of(100, "USD").subtract(Money.of(200, "USD"))).toThrow(
      /negative/,
    );
  });

  it("allows negative result when explicitly permitted", () => {
    const m = Money.of(100, "USD")
      .subtract(Money.of(300, "USD"), { allowNegative: true });
    expect(m.amount).toBe(-200);
  });

  it("multiplies by an integer quantity", () => {
    expect(Money.of(1999, "USD").multiply(3).amount).toBe(5997);
  });

  it("rejects multiplying by a fraction", () => {
    expect(() => Money.of(100, "USD").multiply(1.5)).toThrow(/whole number/);
  });
});

describe("Money comparison", () => {
  it("compares equal amounts", () => {
    expect(Money.of(100, "USD").equals(Money.of(100, "USD"))).toBe(true);
    expect(Money.of(100, "USD").equals(Money.of(101, "USD"))).toBe(false);
  });

  it("isLessThanOrEqual works across boundary", () => {
    expect(Money.of(99, "EUR").isLessThanOrEqual(Money.of(100, "EUR"))).toBe(true);
    expect(Money.of(101, "EUR").isLessThanOrEqual(Money.of(100, "EUR"))).toBe(false);
  });

  it("isLessThanOrEqual rejects different currencies", () => {
    expect(() =>
      Money.of(1, "EUR").isLessThanOrEqual(Money.of(1, "USD")),
    ).toThrow(/currency mismatch/i);
  });
});

describe("parseMajorAmount", () => {
  const ok = (input: string, currency: string, minor: number) =>
    expect(parseMajorAmount(input, currency)).toEqual({ ok: true, minor });
  const bad = (input: string, currency: string, reason: string, opts?: { allowZero?: boolean }) =>
    expect(parseMajorAmount(input, currency, opts)).toEqual({ ok: false, reason });

  it("reads major units into integer minor units", () => {
    ok("500", "EUR", 50_000);
    ok("500.00", "EUR", 50_000);
    ok("1000.5", "EUR", 100_050);
    ok("0.01", "EUR", 1);
    ok(" 12.34 ", "USD", 1_234);
  });

  it("uses the currency's own decimals", () => {
    ok("500", "CZK", 50_000);
    ok("500", "JPY", 500);
    ok("1.234", "KWD", 1_234);
  });

  it("is exact where floats are not", () => {
    ok("1.15", "EUR", 115);
    ok("19.99", "EUR", 1_999);
    ok("0.29", "EUR", 29);
  });

  it("rejects more decimals than the currency allows", () => {
    bad("1.001", "EUR", "decimals");
    bad("500.5", "JPY", "decimals");
    bad("1.0000", "EUR", "decimals");
  });

  it("rejects negatives, signs, separators, exponents and junk", () => {
    for (const input of ["-1", "+1", "1,000", "1e3", "0x10", "abc", "", "  ", ".5", "5.", "1.2.3", "NaN", "Infinity"]) bad(input, "EUR", "format");
  });

  it("rejects zero unless allowed", () => {
    bad("0", "EUR", "range");
    bad("0.00", "EUR", "range");
    expect(parseMajorAmount("0", "EUR", { allowZero: true })).toEqual({ ok: true, minor: 0 });
  });

  it("rejects values over the integer cap", () => {
    ok("21474836.47", "EUR", 2_147_483_647);
    bad("21474836.48", "EUR", "range");
    bad("99999999999999999999", "EUR", "range");
  });
});

describe("Money.taxAt", () => {
  const tax = (amount: number, bps: number) => Money.of(amount, "EUR").taxAt(bps).amount;

  it("tax of 19 percent on 9999 is 1900", () => {
    expect(tax(9999, 1900)).toBe(1900);
  });

  it("rounds a half away from zero", () => {
    expect(tax(5, 1000)).toBe(1);
    expect(tax(-5, 1000)).toBe(-1);
    expect(tax(4, 1000)).toBe(0);
    expect(tax(15, 1000)).toBe(2);
  });

  it("keeps the currency and gives 0 for a zero rate or zero net", () => {
    expect(Money.of(1000, "czk").taxAt(0)).toEqual(Money.of(0, "CZK"));
    expect(tax(0, 2100)).toBe(0);
    expect(Object.is(tax(-4, 1000), 0)).toBe(true);
  });

  it("accepts the rate bounds 0 and 10000", () => {
    expect(tax(1234, 10000)).toBe(1234);
  });

  it("rejects a rate that is not an integer from 0 to 10000", () => {
    for (const bad of [-1, 10001, 19.5, NaN, Infinity]) {
      expect(() => Money.of(100, "EUR").taxAt(bad)).toThrow(/rate/i);
    }
  });

  it("rejects an amount whose product leaves the safe integer range", () => {
    expect(() => Money.of(Number.MAX_SAFE_INTEGER, "EUR").taxAt(10000)).toThrow(/range/i);
  });
});
