import { describe, expect, it } from "vitest";
import * as dec from "./decimal";

const d = (text: string) => {
  const value = dec.parse(text);
  if (!value) throw new Error(`not a decimal: ${text}`);
  return value;
};
const show = (value: dec.Decimal) => dec.format(value);

describe("decimal parse", () => {
  it("reads an optional sign, digits and one optional point", () => {
    for (const ok of ["0", "12", "-12", "+12", "12.50", "-0.005", ".5", "5.", "007"]) expect(dec.parse(ok), ok).not.toBeNull();
  });

  it("refuses everything else", () => {
    for (const bad of ["", " ", "-", "+", ".", "-.", "1.2.3", "1e3", "1,5", " 1", "1 ", "0x10", "NaN", "Infinity", "--1", "1-", "１２", "1_000"]) {
      expect(dec.parse(bad), JSON.stringify(bad)).toBeNull();
    }
  });

  it("refuses more than 40 characters and accepts exactly 40", () => {
    expect(dec.parse("1".repeat(40))).not.toBeNull();
    expect(dec.parse("1".repeat(41))).toBeNull();
    expect(dec.parse(`-${"1".repeat(37)}.1`)).not.toBeNull();
    expect(dec.parse(`-${"1".repeat(38)}.1`)).toBeNull();
    expect(dec.parse("1".repeat(5 * 1024 * 1024))).toBeNull();
  });

  it("keeps the fraction digits as written", () => {
    expect(dec.fractionDigits(d("12.50"))).toBe(2);
    expect(dec.fractionDigits(d("12"))).toBe(0);
    expect(dec.fractionDigits(d("5."))).toBe(0);
    expect(dec.fractionDigits(d("-0.000"))).toBe(3);
  });
});

describe("decimal arithmetic", () => {
  it("adds and subtracts across scales", () => {
    expect(show(dec.add(d("1.5"), d("2.25")))).toBe("3.75");
    expect(show(dec.sub(d("1.5"), d("2.25")))).toBe("-0.75");
    expect(show(dec.add(d("-0.1"), d("0.1")))).toBe("0.0");
  });

  it("compares by value, not by scale", () => {
    expect(dec.cmp(d("1.50"), d("1.5"))).toBe(0);
    expect(dec.cmp(d("-0.0"), d("0"))).toBe(0);
    expect(dec.cmp(d("1.01"), d("1.1"))).toBe(-1);
    expect(dec.cmp(d("-1"), d("-2"))).toBe(1);
  });

  it("takes the absolute value", () => {
    expect(show(dec.abs(d("-2.50")))).toBe("2.50");
    expect(show(dec.abs(d("2.50")))).toBe("2.50");
  });

  it("multiplies exactly, with the scales added", () => {
    expect(show(dec.mul(d("1.5"), d("-2.25")))).toBe("-3.375");
    const a = d("12345678901234567890");
    const b = d("98765432109876543210");
    expect(show(dec.mul(a, b))).toBe("1219326311370217952237463801111263526900");
    expect(show(dec.mul(d("0.1"), d("0.1")))).toBe("0.01");
    expect(show(dec.mul(d("0.1"), d("3")))).toBe("0.3");
  });

  it("does not drift like a float", () => {
    expect(dec.cmp(dec.add(d("0.1"), d("0.2")), d("0.3"))).toBe(0);
  });
});

describe("roundHalfUp", () => {
  it("sends a half toward positive infinity, as XPath round does", () => {
    expect(show(dec.roundHalfUp(d("0.005"), 2))).toBe("0.01");
    expect(show(dec.roundHalfUp(d("2.675"), 2))).toBe("2.68");
    expect(show(dec.roundHalfUp(d("-0.005"), 2))).toBe("0.00");
    expect(show(dec.roundHalfUp(d("-2.675"), 2))).toBe("-2.67");
    expect(show(dec.roundHalfUp(d("-2.676"), 2))).toBe("-2.68");
    expect(show(dec.roundHalfUp(d("2.5"), 0))).toBe("3");
    expect(show(dec.roundHalfUp(d("-2.5"), 0))).toBe("-2");
  });

  it("pads when the value has fewer digits than asked", () => {
    expect(show(dec.roundHalfUp(d("1.5"), 3))).toBe("1.500");
    expect(show(dec.roundHalfUp(d("7"), 2))).toBe("7.00");
  });

  it("is exact on 40 digit values", () => {
    expect(show(dec.roundHalfUp(d("99999999999999999999.995"), 2))).toBe("100000000000000000000.00");
  });
});
