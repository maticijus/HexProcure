const MAX_PG_INT = 2_147_483_647;

export type AutoApprovalReason =
  | "WITHIN_LIMITS"
  | "NOT_CONFIGURED"
  | "INVALID_INPUT"
  | "CURRENCY_MISMATCH"
  | "OVER_ORDER_LIMIT"
  | "OVER_DAILY_LIMIT";

/** Why a token with limits did not get an auto-approval: the limit checks, then the conditions around them. */
export type NotAutoApprovedReason =
  | Exclude<AutoApprovalReason, "WITHIN_LIMITS" | "NOT_CONFIGURED">
  | "NO_ORDER_SCOPE"
  | "EARLIER_ROUND"
  | "OWNER_MAY_NOT_ORDER"
  | "BUDGET";

export interface AutoApprovalInput {
  totalMinor: number;
  currency: string;
  limitMinor: number | null;
  dailyLimitMinor: number | null;
  limitCurrency: string | null;
  spentTodayMinor: number;
}

const validAmount = (n: number) => Number.isInteger(n) && n > 0 && n <= MAX_PG_INT;

/** Pure and fail closed: anything not provably inside the operator's limits is
 *  not auto-approved and falls through to the normal approval rules. */
export function decideAgentAutoApproval(i: AutoApprovalInput): { autoApprove: boolean; reason: AutoApprovalReason } {
  const no = (reason: AutoApprovalReason) => ({ autoApprove: false, reason });
  if (i.limitMinor === null || i.dailyLimitMinor === null || i.limitCurrency === null) return no("NOT_CONFIGURED");
  if (!validAmount(i.totalMinor) || !validAmount(i.limitMinor) || !validAmount(i.dailyLimitMinor)) return no("INVALID_INPUT");
  if (!Number.isInteger(i.spentTodayMinor) || i.spentTodayMinor < 0 || i.dailyLimitMinor < i.limitMinor) return no("INVALID_INPUT");
  if (i.currency !== i.limitCurrency) return no("CURRENCY_MISMATCH");
  if (i.totalMinor > i.limitMinor) return no("OVER_ORDER_LIMIT");
  if (i.totalMinor + i.spentTodayMinor > i.dailyLimitMinor) return no("OVER_DAILY_LIMIT");
  return { autoApprove: true, reason: "WITHIN_LIMITS" };
}
