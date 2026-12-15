import { eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { apiTokens, users } from "@/lib/db/schema";
import { DomainError } from "./p2p/shared";
import { autoApprovedSpendLast24h } from "./p2p/requisitions";

/** What a token may tell its own holder: no hash, nothing about other tokens. */
export async function describeOwnToken(tokenId: string) {
  const [row] = await db.select().from(apiTokens).where(eq(apiTokens.id, tokenId));
  if (!row) throw new DomainError("NOT_FOUND", "Token not found");
  const [owner] = await db.select({ role: users.role }).from(users).where(eq(users.id, row.userId));
  const limit = row.autoApproveLimitMinor;
  const daily = row.autoApproveDailyLimitMinor;
  let autoApprove = null;
  if (limit !== null && daily !== null && row.autoApproveCurrency !== null) {
    const spent = await autoApprovedSpendLast24h(db, row.id);
    autoApprove = {
      limitMinor: limit,
      dailyLimitMinor: daily,
      currency: row.autoApproveCurrency,
      spentLast24hMinor: spent,
      remainingTodayMinor: Math.max(0, daily - spent),
    };
  }
  return {
    kind: row.kind,
    label: row.agentLabel,
    scopes: row.scopes,
    ownerRole: owner?.role ?? null,
    expiresAt: row.expiresAt,
    autoApprove,
  };
}
