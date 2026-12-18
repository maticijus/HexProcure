import { describe, expect, it } from "vitest";
import { addDaysIso, addMonthsIso, daysBetween, isInvoiceOverdue, isValidIsoDate, resolvePaymentTerms } from "./dates";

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

const NONE = { issueDate: null, dueDate: null, paymentTermsDays: null };

describe("resolvePaymentTerms", () => {
  it("due date defaults to issue date plus terms", () => {
    expect(resolvePaymentTerms(NONE, { issueDate: "2026-12-01", paymentTermsDays: 30 })).toEqual({
      ok: true,
      terms: { issueDate: "2026-12-01", dueDate: "2026-12-31", paymentTermsDays: 30 },
    });
  });

  it("keeps an explicit due date and does not recompute it", () => {
    expect(resolvePaymentTerms(NONE, { issueDate: "2026-12-01", dueDate: "2027-01-15", paymentTermsDays: 30 })).toEqual({
      ok: true,
      terms: { issueDate: "2026-12-01", dueDate: "2027-01-15", paymentTermsDays: 30 },
    });
  });

  it("recomputes from the stored issue date when only the terms change", () => {
    const current = { issueDate: "2026-12-01", dueDate: "2026-12-31", paymentTermsDays: 30 };
    expect(resolvePaymentTerms(current, { paymentTermsDays: 14 })).toEqual({
      ok: true,
      terms: { issueDate: "2026-12-01", dueDate: "2026-12-15", paymentTermsDays: 14 },
    });
  });

  it("leaves the due date alone when issue date or terms are missing, and clears it on an explicit null", () => {
    expect(resolvePaymentTerms(NONE, { paymentTermsDays: 30 })).toEqual({ ok: true, terms: { ...NONE, paymentTermsDays: 30 } });
    const current = { issueDate: "2026-12-01", dueDate: "2026-12-31", paymentTermsDays: 30 };
    expect(resolvePaymentTerms(current, { dueDate: null })).toMatchObject({ ok: true, terms: { dueDate: null } });
  });

  it("refuses bad dates, bad terms, wrong types and a due date before the issue date", () => {
    for (const patch of [
      { issueDate: "2026-02-30" },
      { dueDate: "tomorrow" },
      { paymentTermsDays: -1 },
      { paymentTermsDays: 366 },
      { paymentTermsDays: 1.5 },
      { paymentTermsDays: "30" },
      { issueDate: 20261201 },
      { issueDate: "2026-12-10", dueDate: "2026-12-09" },
    ]) {
      expect(resolvePaymentTerms(NONE, patch as never)).toMatchObject({ ok: false });
    }
    expect(resolvePaymentTerms(NONE, { paymentTermsDays: 0 })).toMatchObject({ ok: true });
    expect(resolvePaymentTerms(NONE, { paymentTermsDays: 365 })).toMatchObject({ ok: true });
  });
});

describe("isInvoiceOverdue", () => {
  const base = { status: "APPROVED", paymentStatus: "UNPAID", dueDate: "2026-12-10" };
  it("is true only for an approved, unpaid invoice whose due date is before today", () => {
    expect(isInvoiceOverdue(base, "2026-12-11")).toBe(true);
    expect(isInvoiceOverdue(base, "2026-12-10")).toBe(false);
    expect(isInvoiceOverdue({ ...base, paymentStatus: "PAID" }, "2026-12-11")).toBe(false);
    expect(isInvoiceOverdue({ ...base, status: "MATCHED" }, "2026-12-11")).toBe(false);
    expect(isInvoiceOverdue({ ...base, dueDate: null }, "2026-12-11")).toBe(false);
  });
  it("a SCHEDULED invoice past its due date is overdue", () => {
    expect(isInvoiceOverdue({ ...base, paymentStatus: "SCHEDULED" }, "2026-12-11")).toBe(true);
    expect(isInvoiceOverdue({ ...base, paymentStatus: "SCHEDULED" }, "2026-12-10")).toBe(false);
  });
});
