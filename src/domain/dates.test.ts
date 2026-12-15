import { describe, expect, it } from "vitest";
import { addDaysIso, addMonthsIso, daysBetween, isValidIsoDate } from "./dates";

describe("calendar helpers", () => {
  it("validates real calendar dates only", () => {
    expect(isValidIsoDate("2028-02-29")).toBe(true);
    expect(isValidIsoDate("2027-02-29")).toBe(false);
    expect(isValidIsoDate("2026-13-01")).toBe(false);
    expect(isValidIsoDate("2026-1-1")).toBe(false);
    expect(isValidIsoDate("not a date")).toBe(false);
    expect(isValidIsoDate("9999-12-31")).toBe(true);
    expect(isValidIsoDate("1899-12-31")).toBe(false);
    expect(isValidIsoDate("0050-01-01")).toBe(false);
  });

  it("adds days across month, year and leap boundaries", () => {
    expect(addDaysIso("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDaysIso("2028-02-28", 1)).toBe("2028-02-29");
    expect(addDaysIso("2027-02-28", 1)).toBe("2027-03-01");
    expect(addDaysIso("2028-03-01", -1)).toBe("2028-02-29");
    expect(addDaysIso("2028-02-29", -30)).toBe("2028-01-30");
  });

  it("adds months clamping to the last day of a shorter month", () => {
    expect(addMonthsIso("2026-01-31", 1)).toBe("2026-02-28");
    expect(addMonthsIso("2028-01-31", 1)).toBe("2028-02-29");
    expect(addMonthsIso("2028-02-29", 12)).toBe("2029-02-28");
    expect(addMonthsIso("2028-02-29", 48)).toBe("2032-02-29");
    expect(addMonthsIso("2026-11-30", 3)).toBe("2027-02-28");
    expect(addMonthsIso("2026-12-15", 1)).toBe("2027-01-15");
  });

  it("counts whole days between dates, negative when the target is earlier", () => {
    expect(daysBetween("2026-03-01", "2026-03-01")).toBe(0);
    expect(daysBetween("2028-02-28", "2028-03-01")).toBe(2);
    expect(daysBetween("2027-02-28", "2027-03-01")).toBe(1);
    expect(daysBetween("2026-03-10", "2026-03-01")).toBe(-9);
  });
});


describe("calendar limits", () => {
  it("stops at the last representable date instead of producing a five digit year", () => {
    expect(addDaysIso("9999-12-31", 1)).toBe("9999-12-31");
    expect(addMonthsIso("9999-12-31", 12)).toBe("9999-12-31");
  });
});
