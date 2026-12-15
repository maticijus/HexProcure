import { addDaysIso, addMonthsIso, daysBetween } from "./dates";

export const CONTRACT_TYPES = ["MSA", "SUPPLY", "SERVICE", "LICENCE", "LEASE", "NDA", "OTHER"] as const;
export type ContractType = (typeof CONTRACT_TYPES)[number];

export const STORED_STATUSES = ["DRAFT", "ACTIVE", "TERMINATED"] as const;
export type StoredStatus = (typeof STORED_STATUSES)[number];
export type EffectiveStatus = StoredStatus | "EXPIRING" | "EXPIRED";

export const DEFAULT_ALERT_DAYS = 60;
export const MAX_ALERT_DAYS = 3650;

/** Dates are calendar dates as YYYY-MM-DD strings; "today" is always passed in. */
export interface ContractTerms {
  status: StoredStatus;
  startDate: string;
  endDate: string | null;
  noticePeriodDays: number | null;
  autoRenew: boolean;
  renewalTermMonths: number | null;
}

export interface ContractTimeline {
  effectiveStatus: EffectiveStatus;
  /** End of the running term; rolls forward for auto-renewing contracts. */
  currentEnd: string | null;
  noticeDeadline: string | null;
  /** End date the contract gets if it renews at currentEnd; null unless auto-renewing. */
  nextRenewalEnd: string | null;
  daysToDeadline: number | null;
  daysToEnd: number | null;
}

/** Rolls from the stored end date, never from a clamped one, so month-end days do not drift. */
function runningTermEnd(terms: ContractTerms, today: string): string | null {
  const { endDate, autoRenew, renewalTermMonths } = terms;
  if (!endDate || !autoRenew || !renewalTermMonths || endDate >= today) return endDate;
  let k = Math.max(0, Math.floor(((daysBetween(endDate, today) - 1) / 31) / renewalTermMonths));
  while (addMonthsIso(endDate, k * renewalTermMonths) < today) k += 1;
  return addMonthsIso(endDate, k * renewalTermMonths);
}

function nextRenewal(terms: ContractTerms, currentEnd: string | null): string | null {
  if (!terms.autoRenew || !terms.endDate || !currentEnd || !terms.renewalTermMonths) return null;
  const k = Math.round(monthsBetween(terms.endDate, currentEnd) / terms.renewalTermMonths);
  return addMonthsIso(terms.endDate, (k + 1) * terms.renewalTermMonths);
}

function monthsBetween(fromIso: string, toIso: string): number {
  const [fy, fm] = fromIso.split("-").map(Number);
  const [ty, tm] = toIso.split("-").map(Number);
  return (ty - fy) * 12 + (tm - fm);
}

function effectiveStatus(
  terms: ContractTerms,
  today: string,
  alertDays: number,
  currentEnd: string | null,
  deadline: string | null,
): EffectiveStatus {
  if (terms.status !== "ACTIVE" || !currentEnd || !deadline) return terms.status;
  if (today > currentEnd) return "EXPIRED";
  return today >= addDaysIso(deadline, -alertDays) ? "EXPIRING" : "ACTIVE";
}

export function analyzeContract(terms: ContractTerms, today: string, alertDays = DEFAULT_ALERT_DAYS): ContractTimeline {
  const currentEnd = runningTermEnd(terms, today);
  const noticeDeadline = currentEnd ? addDaysIso(currentEnd, -(terms.noticePeriodDays ?? 0)) : null;
  return {
    effectiveStatus: effectiveStatus(terms, today, alertDays, currentEnd, noticeDeadline),
    currentEnd,
    noticeDeadline,
    nextRenewalEnd: nextRenewal(terms, currentEnd),
    daysToDeadline: noticeDeadline ? daysBetween(today, noticeDeadline) : null,
    daysToEnd: currentEnd ? daysBetween(today, currentEnd) : null,
  };
}

/** Running contracts whose deadline is at most `days` away, including ones already past their notice deadline. */
export function isInAttentionWindow(timeline: ContractTimeline, today: string, days: number): boolean {
  const { effectiveStatus: status, noticeDeadline } = timeline;
  if ((status !== "ACTIVE" && status !== "EXPIRING") || !noticeDeadline) return false;
  return noticeDeadline <= addDaysIso(today, days);
}

export function allowedTransitions(status: StoredStatus): StoredStatus[] {
  if (status === "DRAFT") return ["ACTIVE"];
  if (status === "ACTIVE") return ["TERMINATED"];
  return [];
}

export function canDelete(status: StoredStatus): boolean {
  return status === "DRAFT";
}

export function validateTerms(terms: Omit<ContractTerms, "status">): string[] {
  const errors: string[] = [];
  if (terms.endDate && terms.endDate < terms.startDate) errors.push("endDate must not be before startDate");
  if (terms.autoRenew) {
    if (!terms.renewalTermMonths || terms.renewalTermMonths < 1) {
      errors.push("renewalTermMonths is required when autoRenew is true");
    }
    if (!terms.endDate) errors.push("endDate is required when autoRenew is true");
  } else if (terms.renewalTermMonths !== null) {
    errors.push("renewalTermMonths only applies when autoRenew is true");
  }
  return errors;
}

/** Roles that see every contract in full; the contract owner does too. */
export const CONTRACT_FULL_ROLES: readonly string[] = ["ADMIN", "FINANCE"];

/** What every signed-in role may see: that a contract exists and when its dates fall. */
export const CONTRACT_PUBLIC_FIELDS = [
  "id",
  "number",
  "title",
  "supplierId",
  "supplierName",
  "type",
  "status",
  "effectiveStatus",
  "startDate",
  "endDate",
  "currentEnd",
  "noticeDeadline",
  "nextRenewalEnd",
  "daysToDeadline",
  "daysToEnd",
  "noticePeriodDays",
  "autoRenew",
  "renewalTermMonths",
  "ownerUserId",
  "ownerName",
  "categoryId",
  "categoryName",
  "createdAt",
] as const;

export type ContractPublicField = (typeof CONTRACT_PUBLIC_FIELDS)[number];

export function canSeeContractTerms(actor: { id: string; role: string }, ownerUserId: string): boolean {
  return CONTRACT_FULL_ROLES.includes(actor.role) || actor.id === ownerUserId;
}

/**
 * The one read policy for contracts. ADMIN, FINANCE and the owner get the contract unchanged;
 * everyone else gets the public fields only (no value, currency, notes, termination reason,
 * cost center) and `restricted: true`. Token requests pass the owner user's role like sessions.
 */
export function contractView<T extends Record<ContractPublicField, unknown>>(
  actor: { id: string; role: string },
  contract: T,
): (T & { restricted: false }) | (Pick<T, ContractPublicField> & { restricted: true }) {
  if (canSeeContractTerms(actor, contract.ownerUserId as string)) return { ...contract, restricted: false };
  const out = {} as Pick<T, ContractPublicField>;
  for (const field of CONTRACT_PUBLIC_FIELDS) out[field] = contract[field];
  return { ...out, restricted: true };
}
