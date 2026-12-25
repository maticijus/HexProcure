import { createHash } from "node:crypto";
import { and, eq, lt, sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { idempotencyKeys } from "@/lib/db/schema";
import { recordRefusal } from "@/lib/services/agent-refusals";
import type { Actor } from "./helpers";

const MAX_KEY_LENGTH = 200;
const COMPLETED_HOURS = 24;
/** An unfinished claim older than this has probably committed its write and lost the response. */
const UNCERTAIN_AFTER_SECONDS = 60;

const SUPPORTED: readonly (readonly [string, string])[] = [
  ["POST", "/requisitions"],
  ["POST", "/categories"],
  ["POST", "/requisitions/:id/submit"],
  ["POST", "/requisitions/:id/order"],
  ["POST", "/purchase-orders/:id/receipts"],
  ["POST", "/invoices"],
  ["POST", "/rfqs"],
  ["POST", "/rfqs/:id/quotes"],
  ["POST", "/rfqs/:id/send"],
  ["POST", "/rfqs/:id/award"],
  ["POST", "/contracts"],
];

export function supportsIdempotency(method: string, path: string): boolean {
  const actual = path.split("/").filter(Boolean);
  return SUPPORTED.some(([m, pattern]) => {
    const parts = pattern.split("/").filter(Boolean);
    return m === method.toUpperCase() && parts.length === actual.length && parts.every((p, i) => p === ":id" || p === actual[i]);
  });
}

const fail = (status: number, code: string, message: string) =>
  NextResponse.json({ error: { code, message } }, { status });

/** A refusal that is also counted. `counted` tells the cases apart where the answer's code does not. */
async function refuse(status: number, counted: string, code: string, message: string) {
  await recordRefusal(status, counted);
  return fail(status, code, message);
}

const claimed = (tokenId: string, key: string) => and(eq(idempotencyKeys.tokenId, tokenId), eq(idempotencyKeys.key, key));

/** Opportunistic cleanup on every claim, no scheduler. Every key, finished or not,
 *  lives 24h. An unfinished claim is never taken over earlier: a handler that is
 *  merely slow would otherwise run twice. After a crash the retry gets 409 until
 *  the key expires. */
async function purgeExpired() {
  await db.delete(idempotencyKeys).where(lt(idempotencyKeys.createdAt, sql`now() - interval '${sql.raw(String(COMPLETED_HOURS))} hours'`));
}

/** Replay protection for agent retries. Applies only to token requests that send
 *  an Idempotency-Key. The key is claimed with an insert before the handler runs,
 *  so concurrent retries cannot both execute. Only successful responses are kept.
 *  A failed attempt releases the key so a corrected retry can proceed; once the
 *  handler has succeeded the key is never released, even if storing the response
 *  fails, so a retry cannot repeat a committed write. */
export async function withIdempotency(
  request: Request,
  actor: Actor,
  handler: () => Promise<Response>,
): Promise<Response> {
  const key = request.headers.get("idempotency-key");
  if (!actor.token || key === null) return handler();
  if (!key.trim() || key.length > MAX_KEY_LENGTH) {
    return fail(400, "VALIDATION", `Idempotency-Key must be 1 to ${MAX_KEY_LENGTH} characters`);
  }
  const tokenId = actor.token.id;
  const requestHash = createHash("sha256")
    .update(`${request.method} ${new URL(request.url).pathname}\n${await request.clone().text()}`)
    .digest("hex");

  await purgeExpired();
  const claim = await db.insert(idempotencyKeys).values({ tokenId, key, requestHash }).onConflictDoNothing().returning();
  if (claim.length === 0) return replay(tokenId, key, requestHash);

  const release = () => db.delete(idempotencyKeys).where(claimed(tokenId, key));
  let response: Response;
  try {
    response = await handler();
  } catch (error) {
    await release();
    throw error;
  }
  if (response.status >= 400) {
    await release();
    return response;
  }
  await storeResponse(tokenId, key, response);
  return response;
}

async function storeResponse(tokenId: string, key: string, response: Response) {
  try {
    await db
      .update(idempotencyKeys)
      .set({ statusCode: response.status, response: await response.clone().json() })
      .where(claimed(tokenId, key));
  } catch (error) {
    console.error("Idempotency response not stored; key kept so a retry cannot repeat the write", error);
  }
}

async function replay(tokenId: string, key: string, requestHash: string) {
  const [row] = await db.select().from(idempotencyKeys).where(claimed(tokenId, key));
  if (!row) return refuse(409, "IDEMPOTENCY_RELEASED", "INVALID_STATE", "Idempotency key was just released, retry");
  if (row.requestHash !== requestHash) {
    return refuse(422, "IDEMPOTENCY_MISMATCH", "VALIDATION", "Idempotency-Key was already used for a different request");
  }
  if (row.statusCode === null) {
    const ageSeconds = (Date.now() - row.createdAt.getTime()) / 1000;
    return ageSeconds > UNCERTAIN_AFTER_SECONDS
      ? refuse(409, "IDEMPOTENCY_UNCERTAIN", "IDEMPOTENCY_UNCERTAIN", "An earlier request with this Idempotency-Key never reported back. It may have completed: check the resource before acting, and do not send the same intent under a new key until you know")
      : refuse(409, "IDEMPOTENCY_IN_PROGRESS", "IDEMPOTENCY_IN_PROGRESS", "A request with this Idempotency-Key is still running; check again shortly");
  }
  return NextResponse.json(row.response, { status: row.statusCode, headers: { "idempotent-replay": "true" } });
}
