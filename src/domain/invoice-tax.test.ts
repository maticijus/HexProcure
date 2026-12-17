import { describe, it, expect } from "vitest";
import { billingNetMinor, formatBps, invoiceTaxSummary, parsePercentToBps } from "./invoice-tax";

const line = (quantity: number, unitPriceMinor: number, taxRateBps: number | null, amountMinor: number | null = null) => ({
  quantity,
  unitPriceMinor,
  amountMinor,
  taxRateBps,
});

describe("invoiceTaxSummary", () => {
  it("sums tax per line", () => {
    const s = invoiceTaxSummary([line(1, 9999, 1900), line(3, 1000, 700)], "EUR", null);
    expect(s.netMinor).toBe(12999);
    expect(s.lineTaxMinor).toEqual([1900, 210]);
    expect(s.taxMinor).toBe(2110);
    expect(s.grossMinor).toBe(15109);
  });

  it("rounds each line, not the sum", () => {
    const s = invoiceTaxSummary([line(1, 5, 1000), line(1, 5, 1000)], "EUR", null);
    expect(s.lineTaxMinor).toEqual([1, 1]);
    expect(s.taxMinor).toBe(2);
  });

  it("an unknown rate makes tax and gross null, never 0", () => {
    const s = invoiceTaxSummary([line(1, 1000, 1900), line(1, 500, null)], "EUR", 190);
    expect(s.netMinor).toBe(1500);
    expect(s.lineTaxMinor).toEqual([190, null]);
    expect(s.taxMinor).toBeNull();
    expect(s.grossMinor).toBeNull();
    expect(s.differenceMinor).toBeNull();
  });

  it("a zero rate is known: tax is 0, not null", () => {
    const s = invoiceTaxSummary([line(2, 500, 0)], "EUR", null);
    expect(s.lineTaxMinor).toEqual([0]);
    expect(s.taxMinor).toBe(0);
    expect(s.grossMinor).toBe(1000);
  });

  it("difference is stated minus computed", () => {
    const s = invoiceTaxSummary([line(1, 10000, 2100)], "EUR", 2105);
    expect(s.taxMinor).toBe(2100);
    expect(s.differenceMinor).toBe(5);
    expect(invoiceTaxSummary([line(1, 10000, 2100)], "EUR", 2095).differenceMinor).toBe(-5);
    expect(invoiceTaxSummary([line(1, 10000, 2100)], "EUR", 2100).differenceMinor).toBe(0);
  });

  it("difference is null when no tax was stated", () => {
    expect(invoiceTaxSummary([line(1, 10000, 2100)], "EUR", null).differenceMinor).toBeNull();
  });

  it("net uses amountMinor when present, else quantity times unit price", () => {
    const s = invoiceTaxSummary([line(1, 1, 1000, 5000), line(4, 250, 1000)], "EUR", null);
    expect(s.netMinor).toBe(6000);
    expect(s.taxMinor).toBe(600);
  });

  it("an invoice with no lines has net 0 and tax 0", () => {
    const s = invoiceTaxSummary([], "EUR", null);
    expect(s).toMatchObject({ netMinor: 0, taxMinor: 0, grossMinor: 0 });
  });
});

describe("parsePercentToBps", () => {
  const ok = (input: string, bps: number) => expect(parsePercentToBps(input)).toEqual({ ok: true, bps });
  const bad = (input: string) => expect(parsePercentToBps(input)).toEqual({ ok: false });

  it("reads whole and fractional percents without floats", () => {
    ok("19", 1900);
    ok("0", 0);
    ok("7.5", 750);
    ok("9.99", 999);
    ok("0.05", 5);
    ok("100", 10000);
    ok("100.00", 10000);
    ok(" 21 ", 2100);
  });

  it("rejects signs, separators, more than two decimals and anything above 100", () => {
    for (const input of ["", "-1", "+5", "1,5", "1.234", "100.01", "101", "abc", "1e2", ".5", "5."]) bad(input);
  });
});

describe("formatBps", () => {
  it("shows basis points as a percent without floats", () => {
    expect(formatBps(1900)).toBe("19%");
    expect(formatBps(750)).toBe("7.5%");
    expect(formatBps(5)).toBe("0.05%");
    expect(formatBps(0)).toBe("0%");
    expect(formatBps(10000)).toBe("100%");
  });
});

describe("billingNetMinor", () => {
  it("bills amountMinor on SERVICE lines only, else quantity times unit price", () => {
    const line = { quantity: 3, unitPriceMinor: 100, amountMinor: 5 };
    expect(billingNetMinor({ ...line, kind: "SERVICE" })).toBe(5);
    expect(billingNetMinor({ ...line, kind: "SERVICE", amountMinor: null })).toBe(300);
    expect(billingNetMinor({ ...line, kind: "GOODS" })).toBe(300);
    expect(billingNetMinor({ ...line, kind: null })).toBe(300);
  });
});
