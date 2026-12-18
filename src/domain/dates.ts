/** Calendar dates are YYYY-MM-DD strings; all arithmetic is in UTC so no time zone can shift a date. */
const MIN_YEAR = 1900;
const MAX_ISO = "9999-12-31";
const ISO = /^(\d{4})-(\d{2})-(\d{2})$/;
const DAY_MS = 86_400_000;

const toUtc = (iso: string) => {
  const [, y, m, d] = ISO.exec(iso)!;
  return Date.UTC(Number(y), Number(m) - 1, Number(d));
};
const fromUtc = (ms: number) => {
  const iso = new Date(ms).toISOString();
  return iso.startsWith("+") ? MAX_ISO : iso.slice(0, 10);
};

export function isValidIsoDate(value: string): boolean {
  return ISO.test(value) && Number(value.slice(0, 4)) >= MIN_YEAR && fromUtc(toUtc(value)) === value;
}

export function addDaysIso(iso: string, days: number): string {
  return fromUtc(toUtc(iso) + days * DAY_MS);
}

/** Clamps to the last day of a shorter month: 2026-01-31 + 1 month = 2026-02-28. */
export function addMonthsIso(iso: string, months: number): string {
  const [, y, m, d] = ISO.exec(iso)!;
  const total = Number(y) * 12 + (Number(m) - 1) + months;
  const year = Math.floor(total / 12);
  const month = total % 12;
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return fromUtc(Date.UTC(year, month, Math.min(Number(d), lastDay)));
}

export function daysBetween(fromIso: string, toIso: string): number {
  return Math.round((toUtc(toIso) - toUtc(fromIso)) / DAY_MS);
}


export interface PaymentTerms {
  issueDate: string | null;
  dueDate: string | null;
  paymentTermsDays: number | null;
}

export type PaymentTermsResult = { ok: true; terms: PaymentTerms } | { ok: false; message: string };

const MAX_TERMS_DAYS = 365;

/** Applies a patch to the stored terms. The due date defaults to issue date plus terms when the patch
 *  names the issue date or the terms and leaves the due date out; an explicit due date always wins. */
export function resolvePaymentTerms(current: PaymentTerms, patch: Partial<Record<keyof PaymentTerms, unknown>>): PaymentTermsResult {
  for (const key of ["issueDate", "dueDate"] as const) {
    const v = patch[key];
    if (v !== undefined && v !== null && (typeof v !== "string" || !isValidIsoDate(v))) {
      return { ok: false, message: `${key} must be a calendar date as YYYY-MM-DD` };
    }
  }
  const days = patch.paymentTermsDays;
  if (days !== undefined && days !== null && (typeof days !== "number" || !Number.isInteger(days) || days < 0 || days > MAX_TERMS_DAYS)) {
    return { ok: false, message: `paymentTermsDays must be an integer from 0 to ${MAX_TERMS_DAYS}` };
  }
  const terms: PaymentTerms = {
    issueDate: patch.issueDate === undefined ? current.issueDate : (patch.issueDate as string | null),
    dueDate: patch.dueDate === undefined ? current.dueDate : (patch.dueDate as string | null),
    paymentTermsDays: days === undefined ? current.paymentTermsDays : (days as number | null),
  };
  const derives = patch.dueDate === undefined && (patch.issueDate !== undefined || days !== undefined);
  if (derives && terms.issueDate !== null && terms.paymentTermsDays !== null) {
    terms.dueDate = addDaysIso(terms.issueDate, terms.paymentTermsDays);
  }
  if (terms.issueDate !== null && terms.dueDate !== null && terms.dueDate < terms.issueDate) {
    return { ok: false, message: "dueDate must not be before issueDate" };
  }
  return { ok: true, terms };
}

/** Derived, never stored: an approved invoice that is not paid (unpaid or scheduled) after its due date (both ISO dates). */
export function isInvoiceOverdue(
  invoice: { status: string; paymentStatus: string; dueDate: string | null },
  today: string,
): boolean {
  return invoice.status === "APPROVED" && invoice.paymentStatus !== "PAID" && invoice.dueDate !== null && invoice.dueDate < today;
}
