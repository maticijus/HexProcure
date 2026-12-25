import { sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { agentRefusals } from "@/lib/db/schema";
import { routePattern } from "@/domain/scopes";
import { isUuid } from "@/lib/ids";
import { currentRefusalCaller } from "./actor-context";

/** What of a request may be stored: closed values and an id, never its text. */
export interface RefusalFacts {
  method: string;
  route: string;
  entityId: string | null;
}

export const REFUSAL_RETENTION_DAYS = 90;

const API_PREFIX = "/api/v1";
const METHODS = new Set(["GET", "POST", "PATCH", "PUT", "DELETE"]);
const CLEANUP_INTERVAL_MS = 3_600_000;

/** Path relative to /api/v1, or "" outside it. */
export function apiPath(url: string): string {
  const { pathname } = new URL(url);
  return pathname.startsWith(`${API_PREFIX}/`) ? pathname.slice(API_PREFIX.length) : "";
}

export function requestFacts(method: string, url: string): RefusalFacts {
  const path = apiPath(url);
  const upper = method.toUpperCase();
  const known = METHODS.has(upper) ? upper : "OTHER";
  return { method: known, route: routePattern(known, path), entityId: path.split("/").find(isUuid) ?? null };
}

let lastCleanup = 0;

/** For tests. */
export function resetRefusalState(): void {
  lastCleanup = 0;
}

async function purgeOld() {
  if (Date.now() - lastCleanup < CLEANUP_INTERVAL_MS) return;
  lastCleanup = Date.now();
  await db.delete(agentRefusals).where(sql`${agentRefusals.day} < (now() at time zone 'utc')::date - ${REFUSAL_RETENTION_DAYS}::int`);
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
