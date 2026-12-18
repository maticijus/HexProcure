import { describe, expect, it } from "vitest";
import { ageOpenItems, agingBucket, openAmount, payableGross } from "./payables";

const line = (quantity: number, unitPriceMinor: number, taxRateBps: number | null = null) => ({ quantity, unitPriceMinor, taxRateBps });

describe("payableGross", () => {
  it("an invoice with a stated tax ages at net plus the stated tax", () => {
    expect(payableGross([line(2, 5_000)], "EUR", 1_900)).toEqual({ netMinor: 10_000, grossMinor: 11_900, taxKnown: true });
  });

  it("a stated tax wins over the computed tax when both are known", () => {
    expect(payableGross([line(1, 10_000, 1_900)], "EUR", 1_500)).toEqual({ netMinor: 10_000, grossMinor: 11_500, taxKnown: true });
  });

  it("an invoice with every rate known and no stated tax ages at net plus computed tax", () => {
    expect(payableGross([line(1, 10_000, 1_900), line(1, 1_000, 700)], "EUR", null)).toEqual({
      netMinor: 11_000,
      grossMinor: 11_000 + 1_900 + 70,
      taxKnown: true,
    });
  });

  it("an invoice with neither ages at net and is marked tax unknown", () => {
    expect(payableGross([line(1, 10_000, 1_900), line(1, 1_000, null)], "EUR", null)).toEqual({
      netMinor: 11_000,
      grossMinor: 11_000,
      taxKnown: false,
    });
  });
});

describe("openAmount", () => {
  const invoice = { lines: [line(1, 10_000)], currency: "EUR", statedTaxMinor: 2_000 };
  const credit = { lines: [line(1, 2_500)], currency: "EUR", statedTaxMinor: 500 };

  it("an approved credit note lowers the open amount of its invoice", () => {
    expect(openAmount(invoice, [credit])).toEqual({ openMinor: 9_000, taxKnown: true });
  });

  it("a credit note that is not approved changes nothing", () => {
    expect(openAmount(invoice, [])).toEqual({ openMinor: 12_000, taxKnown: true });
  });

  it("may go to zero or below, and taxKnown is false when any part is", () => {
    const big = { lines: [line(1, 20_000)], currency: "EUR", statedTaxMinor: null };
    expect(openAmount(invoice, [big])).toEqual({ openMinor: -8_000, taxKnown: false });
  });
});

describe("agingBucket", () => {
  it("a due date of today is not due", () => {
    expect(agingBucket("2026-12-18", "2026-12-18")).toBe("notDue");
    expect(agingBucket("2027-01-01", "2026-12-18")).toBe("notDue");
  });

  it("1, 30, 31, 60, 61, 90 and 91 days past due land in the right bucket", () => {
    const today = "2026-12-18";
    const back = (days: number) => new Date(Date.UTC(2026, 11, 18 - days)).toISOString().slice(0, 10);
    expect([1, 30, 31, 60, 61, 90, 91].map((d) => agingBucket(back(d), today))).toEqual([
      "d1_30",
      "d1_30",
      "d31_60",
      "d31_60",
      "d61_90",
      "d61_90",
      "over90",
    ]);
  });

  it("an invoice without a due date has its own column", () => {
    expect(agingBucket(null, "2026-12-18")).toBe("noDueDate");
  });
});

describe("ageOpenItems", () => {
  const item = (currency: string, supplierName: string, dueDate: string | null, openMinor: number, taxKnown = true) => ({
    currency,
    supplierId: supplierName,
    supplierName,
    dueDate,
    openMinor,
    taxKnown,
  });

  it("sums are integers per currency and there is no total across currencies", () => {
    const report = ageOpenItems(
      [
        item("EUR", "Acme", "2026-12-01", 1_000),
        item("EUR", "Acme", "2026-12-20", 250),
        item("EUR", "Beta", null, 400, false),
        item("USD", "Acme", "2026-10-01", 700),
      ],
      "2026-12-18",
    );
    expect(report.map((c) => c.currency)).toEqual(["EUR", "USD"]);
    const eur = report[0];
    expect(eur.suppliers.map((s) => s.supplierName)).toEqual(["Acme", "Beta"]);
    expect(eur.suppliers[0]).toMatchObject({ d1_30: 1_000, notDue: 250, totalMinor: 1_250, taxUnknown: false });
    expect(eur.suppliers[1]).toMatchObject({ noDueDate: 400, totalMinor: 400, taxUnknown: true });
    expect(eur.total).toMatchObject({ d1_30: 1_000, notDue: 250, noDueDate: 400, totalMinor: 1_650, taxUnknown: true });
    expect(report[1].total).toMatchObject({ d61_90: 700, totalMinor: 700 });
    expect(report[1].total.totalMinor).not.toBe(2_350);
  });

  it("throws on a sum that is not a safe integer", () => {
    expect(() =>
      ageOpenItems([item("EUR", "A", null, Number.MAX_SAFE_INTEGER), item("EUR", "A", null, 5)], "2026-12-18"),
    ).toThrow();
  });
});
