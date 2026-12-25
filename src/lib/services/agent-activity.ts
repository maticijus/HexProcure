import { and, desc, eq, not, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { agentRefusals, apiTokens, requisitions, users } from "@/lib/db/schema";
import { isUuid } from "@/lib/ids";
import { expiredRefusal, REFUSAL_RETENTION_DAYS } from "./agent-refusals";
import { listAuditLog, parseAuditLogQuery } from "./audit-log";
import { DomainError } from "./p2p/shared";
import { autoApprovedSpendLast24h } from "./p2p/requisitions";

const MAX_REFUSALS = 200;

/** The part of the 24h spend whose requisition was cancelled since: it still counts toward the daily limit. */
async function cancelledLast24h(tokenId: string): Promise<number> {
  const [row] = await db
    .select({ total: sql<string>`coalesce(sum(${requisitions.autoApprovedTotalMinor}), 0)::text` })
    .from(requisitions)
    .where(sql`${requisitions.autoApprovedTokenId} = ${tokenId} AND ${requisitions.autoApprovedAt} > now() - interval '24 hours' AND ${requisitions.status} = 'CANCELLED'`);
  return Number(row.total);
}

async function limitsOf(row: typeof apiTokens.$inferSelect) {
  const { autoApproveLimitMinor: limitMinor, autoApproveDailyLimitMinor: dailyLimitMinor, autoApproveCurrency: currency } = row;
  if (limitMinor === null || dailyLimitMinor === null || currency === null) return null;
  return {
    limitMinor,
    dailyLimitMinor,
    currency,
    spentLast24hMinor: await autoApprovedSpendLast24h(db, row.id),
    cancelledLast24hMinor: await cancelledLast24h(row.id),
  };
}

/** What one agent token did and what it was refused. The reader is a signed-in person, never a token:
 *  an ADMIN, or the owner of the token. Everyone else gets the same answer as for no token at all. */
export async function getAgentActivity(reader: { id: string; role: string }, tokenId: string, params: URLSearchParams) {
  if (!isUuid(tokenId)) throw new DomainError("VALIDATION", "Token id must be a UUID");
  // only these two come from the caller: the token filter is the path's
  const query = new URLSearchParams({ tokenId });
  for (const name of ["cursor", "limit"]) {
    const value = params.get(name);
    if (value !== null) query.set(name, value);
  }
  const parsed = parseAuditLogQuery(query);
  const [found] = await db
    .select({ token: apiTokens, ownerName: users.name })
    .from(apiTokens)
    .innerJoin(users, eq(users.id, apiTokens.userId))
    .where(and(eq(apiTokens.id, tokenId), eq(apiTokens.kind, "agent"), reader.role === "ADMIN" ? undefined : eq(apiTokens.userId, reader.id)));
  if (!found) throw new DomainError("NOT_FOUND", "Agent token not found");
  const { token, ownerName } = found;

  const refused = await db
    .select({
      day: agentRefusals.day,
      method: agentRefusals.method,
      route: agentRefusals.route,
      status: agentRefusals.status,
      code: agentRefusals.code,
      count: agentRefusals.count,
      firstAt: agentRefusals.firstAt,
      lastAt: agentRefusals.lastAt,
      entityId: agentRefusals.lastEntityId,
    })
    .from(agentRefusals)
    .where(and(eq(agentRefusals.tokenId, token.id), not(expiredRefusal)))
    .orderBy(desc(agentRefusals.lastAt))
    .limit(MAX_REFUSALS);

  return {
    token: {
      id: token.id,
      label: token.agentLabel,
      ownerName,
      scopes: token.scopes,
      createdAt: token.createdAt,
      expiresAt: token.expiresAt,
      revokedAt: token.revokedAt,
      lastUsedAt: token.lastUsedAt,
      autoApprove: await limitsOf(token),
    },
    // the audit filter compares text: the id of the row, not the caller's spelling of it
    done: await listAuditLog({ ...parsed, tokenId: token.id }),
    refused: { items: refused, retentionDays: REFUSAL_RETENTION_DAYS },
  };
}
