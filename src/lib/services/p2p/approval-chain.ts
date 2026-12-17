import { and, asc, eq, isNull } from "drizzle-orm";
import { approvalRules } from "@/lib/db/schema";
import { Money } from "@/domain/money";
import { resolveApprovalChain } from "@/domain/approval";
import { DomainError, type Tx } from "./shared";

/** The steps the active rules of this currency require for this amount, in order. */
export async function loadApprovalChain(tx: Tx, currency: string, totalMinor: number) {
  const rules = await tx
    .select()
    .from(approvalRules)
    .where(and(eq(approvalRules.currency, currency), isNull(approvalRules.archivedAt)))
    .orderBy(asc(approvalRules.sequence));
  if (rules.length === 0) {
    throw new DomainError("INVALID_STATE", "No approval rules configured");
  }
  const mapped = rules.map((r) => ({
    id: r.id,
    minAmount: Money.of(r.minMinor, r.currency),
    maxAmount: r.maxMinor === null ? undefined : Money.of(r.maxMinor, r.currency),
    approverRole: r.approverRole,
  }));
  try {
    return resolveApprovalChain(Money.of(totalMinor, currency), mapped);
  } catch (error) {
    // The domain throws plain errors for "no rule matches" and for a broken rule set.
    throw new DomainError("INVALID_STATE", (error as Error).message);
  }
}
