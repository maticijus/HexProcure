import { eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { users } from "@/lib/db/schema";
import { getAuthSecret } from "@/lib/auth-secret";
import { verifySessionToken, SESSION_COOKIE } from "@/lib/auth";
import { verifyApiToken, type TokenContext } from "@/lib/services/api-tokens";
import { supportsIdempotency } from "@/lib/api/idempotency";
import { beginActorContext } from "@/lib/services/actor-context";
import { apiPath, BEARER, recordRefusal, requestFacts } from "@/lib/services/agent-refusals";
import { LEGACY_FULL_SCOPE, requiredScope, tokenAllows, type Scope } from "@/domain/scopes";
import { isSessionLive } from "@/lib/services/sessions";
import { DomainError } from "@/lib/services/p2p";

type Holder = ReturnType<typeof beginActorContext>;

const STATUS_BY_CODE: Record<DomainError["code"], number> = {
  VALIDATION: 400,
  NOT_FOUND: 404,
  INVALID_STATE: 409,
  BUDGET_EXCEEDED: 422,
  FORBIDDEN: 403,
  LLM_UNAVAILABLE: 503,
  LICENSE_REQUIRED: 402,
  UNAUTHENTICATED: 401,
  RATE_LIMITED: 429,
};

const RECORDED_STATUSES = new Set([403, 409, 422, 429]);

/** A missing token scope: answered as FORBIDDEN, counted as SCOPE. */
class ScopeRefusal extends DomainError {
  constructor(message: string) {
    super("FORBIDDEN", message);
  }
}

export async function errorToResponse(error: unknown) {
  if (error instanceof DomainError) {
    const status = STATUS_BY_CODE[error.code];
    if (RECORDED_STATUSES.has(status)) await recordRefusal(status, error instanceof ScopeRefusal ? "SCOPE" : error.code);
    return NextResponse.json(
      { error: { code: error.code, message: error.message, details: error.details } },
      { status },
    );
  }
  console.error("Unhandled API error", error);
  return NextResponse.json(
    { error: { code: "INTERNAL", message: "Internal server error" } },
    { status: 500 },
  );
}

export function readSessionCookie(request: Request): string | null {
  const header = request.headers.get("cookie");
  if (!header) return null;
  for (const part of header.split(";")) {
    const [name, ...rest] = part.trim().split("=");
    if (name === SESSION_COOKIE) return rest.join("=");
  }
  return null;
}

const isSafeMethod = (m: string) => ["GET", "HEAD", "OPTIONS"].includes(m.toUpperCase());

/** The one place a token's scopes are enforced: every route resolves its caller
 *  here, and a token request needs the scope for its resource and method. The
 *  owner's role checks in the routes and services still apply on top, so the
 *  effective permission is role AND scope. A request that presents a token never
 *  falls back to a session cookie. */
async function actorFromToken(request: Request, plaintext: string, holder: Holder) {
  const resolved = await verifyApiToken(plaintext);
  if (!resolved) {
    throw new DomainError("FORBIDDEN", "Invalid or revoked API token");
  }
  // filled before the checks below, so their refusals are attributed
  const token = { id: resolved.token.id, kind: resolved.token.kind, label: resolved.token.agentLabel };
  holder.caller = { token, facts: requestFacts(request.method, request.url) };
  const path = apiPath(request.url);
  if (request.headers.has("idempotency-key") && !isSafeMethod(request.method) && !supportsIdempotency(request.method, path)) {
    throw new DomainError("VALIDATION", "Idempotency-Key is not supported on this endpoint; remove the header");
  }
  if (!tokenAllows(resolved.token.scopes, request.method, path)) {
    const needed = requiredScope(request.method, path);
    throw new ScopeRefusal(needed ? `Token lacks scope ${needed}` : "Token cannot call this endpoint");
  }
  const [user] = await db.select().from(users).where(eq(users.id, resolved.id));
  if (!user) throw new DomainError("NOT_FOUND", "Unknown user");
  return { user, token: resolved.token };
}

export type Actor = typeof users.$inferSelect & { token: TokenContext | null };

/** For routes whose scope depends on the request (e.g. an entity type): token requests need it, sessions are unaffected. */
export function requireScope(actor: Actor, scope: Scope): void {
  if (!actor.token || actor.token.scopes.includes(LEGACY_FULL_SCOPE) || actor.token.scopes.includes(scope)) return;
  throw new ScopeRefusal(`Token lacks scope ${scope}`);
}

/** Routes that only a signed-in ADMIN session may call. `tokenAllows` lets a legacy full-scope
 *  token through before it reads the scope line, so tokens are refused here, not by the scope table. */
export async function getSessionAdmin(request: Request): Promise<Actor> {
  const actor = await getActor(request);
  if (actor.token !== null) throw new DomainError("FORBIDDEN", "This endpoint needs a signed-in ADMIN session; API tokens are refused");
  if (actor.role !== "ADMIN") throw new DomainError("FORBIDDEN", "Requires ADMIN role");
  return actor;
}

export function getActor(request: Request): Promise<Actor> {
  const holder = beginActorContext();
  return resolveActor(request, holder).then((actor) => {
    if (actor.token) holder.token = holder.caller!.token;
    return actor;
  });
}

async function resolveActor(request: Request, holder: Holder): Promise<Actor> {
  // Any Authorization header makes this a token request: it is never mixed with
  // the cookie, so a bad header cannot quietly become a session request.
  const authHeader = request.headers.get("authorization");
  if (authHeader !== null) {
    const plaintext = BEARER.exec(authHeader)?.[1];
    if (!plaintext) throw new DomainError("UNAUTHENTICATED", "Malformed Authorization header; expected Bearer hxp_...");
    const { user, token } = await actorFromToken(request, plaintext, holder);
    return { ...user, token };
  }

  const token = readSessionCookie(request);
  if (!token) {
    throw new DomainError("FORBIDDEN", "Authentication required");
  }
  const payload = verifySessionToken(token, getAuthSecret());
  if (!payload || !(await isSessionLive(token))) {
    throw new DomainError("FORBIDDEN", "Invalid or expired session");
  }
  const [user] = await db.select().from(users).where(eq(users.id, payload.userId));
  if (!user) {
    throw new DomainError("NOT_FOUND", "Unknown user");
  }
  return { ...user, token: null };
}

export async function readJson<T>(request: Request): Promise<T> {
  try {
    return (await request.json()) as T;
  } catch {
    throw new DomainError("INVALID_STATE", "Invalid JSON body");
  }
}
