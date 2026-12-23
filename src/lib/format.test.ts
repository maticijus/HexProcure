import { afterEach, describe, it, expect } from "vitest";
import { definePack, locales } from "./i18n";
import { currencySymbol, formatDate, formatDateValue, formatMoney, toMinorUnits, toMajorUnitsInput } from "./format";

const plain = (s: string) => s.replace(/ /g, " ");

describe("formatMoney", () => {
  it("formats EUR with two decimals", () => {
    expect(plain(formatMoney(123_456, "EUR"))).toBe("€1,234.56");
  });

  it("formats USD with two decimals", () => {
    expect(plain(formatMoney(5, "USD"))).toBe("$0.05");
  });

  it("treats JPY as a zero-decimal currency", () => {
    expect(plain(formatMoney(1_500, "JPY"))).toBe("¥1,500");
  });

  it("formats CZK in a Czech locale", () => {
    expect(plain(formatMoney(1_234_500, "CZK", "cs-CZ"))).toBe("12 345,00 Kč");
  });

  it("formats negative amounts", () => {
    expect(plain(formatMoney(-250, "EUR"))).toBe("-€2.50");
  });

  it("rejects fractional minor units", () => {
    expect(() => formatMoney(1.5, "EUR")).toThrow();
  });

  it("rejects malformed currency codes", () => {
    expect(() => formatMoney(100, "eu")).toThrow();
  });
});

describe("toMinorUnits", () => {
  it("scales by the currency's fraction digits", () => {
    expect(toMinorUnits(12.34, "EUR")).toBe(1_234);
    expect(toMinorUnits(1_500, "JPY")).toBe(1_500);
  });
});

describe("currencySymbol", () => {
  it("returns the symbol for the currency", () => {
    expect(currencySymbol("EUR")).toBe("€");
    expect(currencySymbol("USD")).toBe("$");
  });
});

describe("toMajorUnitsInput", () => {
  it("renders minor units with the currency's decimals", () => {
    expect(toMajorUnitsInput(12345, "EUR")).toBe("123.45");
    expect(toMajorUnitsInput(500, "JPY")).toBe("500");
  });
});

describe("formatDate", () => {
  it("formats a calendar date without shifting it across time zones", () => {
    expect(formatDate("2026-12-31")).toBe("31 Dec 2026");
    expect(formatDate("2028-02-29")).toBe("29 Feb 2028");
    expect(formatDate("2026-01-01")).toBe("1 Jan 2026");
  });
});

describe("formatDateValue", () => {
  it("shows a calendar date, a timestamp string and a Date the same way, in UTC", () => {
    expect(formatDateValue("2026-12-04")).toBe("4 Dec 2026");
    expect(formatDateValue("2026-12-04T23:30:00.000Z")).toBe("4 Dec 2026");
    expect(formatDateValue(new Date("2026-12-04T00:10:00Z"))).toBe("4 Dec 2026");
  });
});

describe("formats follow the active locale", () => {
  afterEach(() => {
    delete locales.de;
    delete process.env.HEXPROCURE_LOCALE;
  });

  it("keeps the English display for en and pirate: en-US money, en-GB dates", () => {
    for (const locale of ["en", "pirate"]) {
      process.env.HEXPROCURE_LOCALE = locale;
      expect(plain(formatMoney(123_456, "USD"))).toBe("$1,234.56");
      expect(plain(formatMoney(1_500, "JPY"))).toBe("\u00a51,500");
      expect(currencySymbol("USD")).toBe("$");
      expect(formatDate("2026-12-31")).toBe("31 Dec 2026");
    }
  });

  it("follows the language tag of another pack, with the minor units unchanged", () => {
    locales.de = definePack("de", {});
    process.env.HEXPROCURE_LOCALE = "de";
    expect(plain(formatMoney(123_456, "EUR"))).toBe("1.234,56 \u20ac");
    expect(formatDate("2026-12-31")).toBe("31. Dez. 2026");
    expect(formatDateValue("2026-12-31T23:30:00.000Z")).toBe("31. Dez. 2026");
    expect(toMinorUnits(12.34, "EUR")).toBe(1_234);
    expect(toMajorUnitsInput(12345, "EUR")).toBe("123.45");
  });
});
