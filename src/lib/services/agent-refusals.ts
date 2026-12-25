import { sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { agentRefusals, apiTokens, users } from "@/lib/db/schema";
import { routePattern } from "@/domain/scopes";
import { isUuid } from "@/lib/ids";
import { currentRefusalCaller } from "./actor-context";
import { hashToken } from "./api-tokens";

/** What of a request may be stored: closed values and an id, never its text. */
export interface RefusalFacts {
  method: string;
  route: string;
  entityId: string | null;
}

export const REFUSAL_RETENTION_DAYS = 90;
export const BEARER = /^bearer[ \t]+(hxp_\S+)$/i;

const API_PREFIX = "/api/v1";
const METHODS = new Set(["GET", "POST", "PATCH", "PUT", "DELETE"]);
const CLEANUP_INTERVAL_MS = 3_600_000;
const RATE_LIMITED_PER_MINUTE = 30;
const RATE_LIMITED_WAIT_MS = 100;

/** Path relative to /api/v1, or "" outside it. */
export function apiPath(url: string): string {
  const { pathname } = new URL(url);
  return pathname.startsWith(`${API_PREFIX}/`) ? pathname.slice(API_PREFIX.length) : "";
}

export function requestFacts(method: string, url: string): RefusalFacts {
  const path = apiPath(url);
  const upper = method.toUpperCase();
  const known = METHODS.has(upper) ? upper : "OTHER";
  // the pattern takes the verb as sent: a HEAD is stored as OTHER under the route its scope check matched
  return { method: known, route: routePattern(method, path), entityId: path.split("/").find(isUuid) ?? null };
}

let lastCleanup = 0;
let rateLimitedWrites: number[] = [];

/** For tests. */
export function resetRefusalState(): void {
  lastCleanup = 0;
  rateLimitedWrites = [];
}

/** Past the retention days: the cleanup deletes these rows and the activity read leaves them out. */
export const expiredRefusal = sql`${agentRefusals.day} < (now() at time zone 'utc')::date - ${REFUSAL_RETENTION_DAYS}::int`;

async function purgeOld() {
  if (Date.now() - lastCleanup < CLEANUP_INTERVAL_MS) return;
  lastCleanup = Date.now();
  await db.delete(agentRefusals).where(expiredRefusal);
}

/** A failed record must never change the refusal it records, and an error message can name the host. */
function logFailure(error: unknown) {
  const e = error as { code?: unknown; name?: unknown; cause?: { code?: unknown } } | null;
  console.error("[agent-refusals] not recorded", e?.cause?.code ?? e?.code ?? e?.name ?? "error");
}

/** Counts the refusal of the current request when an agent token made it. Never throws. */
export async function recordRefusal(status: number, code: string): Promise<void> {
  const caller = currentRefusalCaller();
  if (!caller) return;
  try {
    await db
      .insert(agentRefusals)
      .values({
        tokenId: caller.tokenId,
        day: sql`(now() at time zone 'utc')::date`,
        method: caller.facts.method,
        route: caller.facts.route,
        status,
        code,
        lastEntityId: caller.facts.entityId,
      })
      .onConflictDoUpdate({
        target: [agentRefusals.tokenId, agentRefusals.day, agentRefusals.method, agentRefusals.route, agentRefusals.status, agentRefusals.code],
        set: { count: sql`${agentRefusals.count} + 1`, lastAt: sql`now()`, lastEntityId: caller.facts.entityId },
      });
    await purgeOld();
  } catch (error) {
    logFailure(error);
  }
}

/** The 429 of the proxy comes before the route resolves a caller, so one statement both checks the
 *  token (the conditions of verifyApiToken, agents only) and counts. The cap keeps a flood of bad
 *  tokens from becoming a flood of queries. The 429 waits for the write only shortly: a submit can
 *  hold the token row. Never throws. */
export async function recordRateLimited(request: Request, now = Date.now()): Promise<void> {
  const plaintext = BEARER.exec(request.headers.get("authorization") ?? "")?.[1];
  if (!plaintext) return;
  rateLimitedWrites = rateLimitedWrites.filter((at) => now - at < 60_000);
  if (rateLimitedWrites.length >= RATE_LIMITED_PER_MINUTE) return;
  rateLimitedWrites.push(now);
  const { method, route, entityId } = requestFacts(request.method, request.url);
  const write = (async () => {
    await db.execute(sql`
      INSERT INTO ${agentRefusals} (token_id, day, method, route, status, code, last_entity_id)
      SELECT t.id, (now() at time zone 'utc')::date, ${method}, ${route}, 429, 'RATE_LIMITED', ${entityId}::uuid
      FROM ${apiTokens} t JOIN ${users} u ON u.id = t.user_id
      WHERE t.token_hash = ${hashToken(plaintext)} AND t.kind = 'agent' AND t.revoked_at IS NULL
        AND (t.expires_at IS NULL OR t.expires_at > now()) AND u.deactivated_at IS NULL
      ON CONFLICT (token_id, day, method, route, status, code)
      DO UPDATE SET count = agent_refusals.count + 1, last_at = now(), last_entity_id = excluded.last_entity_id`);
  })().catch(logFailure);
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([write, new Promise((resolve) => (timer = setTimeout(resolve, RATE_LIMITED_WAIT_MS)))]);
  clearTimeout(timer);
}
