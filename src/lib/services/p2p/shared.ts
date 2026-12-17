import { sql } from "drizzle-orm";
import type { db } from "@/lib/db";
import { MAX_TOTAL_MINOR, totalWithinLimit } from "@/domain/sourcing";
import { auditEvents } from "@/lib/db/schema";
import { currentTokenAttribution } from "@/lib/services/actor-context";

export class DomainError extends Error {
  constructor(
    readonly code:
      | "NOT_FOUND"
      | "INVALID_STATE"
      | "BUDGET_EXCEEDED"
      | "FORBIDDEN"
      | "LLM_UNAVAILABLE"
      | "LICENSE_REQUIRED"
      | "VALIDATION"
      | "UNAUTHENTICATED"
      | "RATE_LIMITED",
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

/** Payment terms, payments and invoice approval are a human sign-off: no API token, not even legacy:full, passes. */
export function assertSession(message: string) {
  if (currentTokenAttribution()) throw new DomainError("FORBIDDEN", message);
}

/** Billing net of one invoice line in SQL: amount_minor counts on SERVICE lines only, everything else
 *  bills at quantity times unit price. Needs invoice_lines as il and po_lines as pl in scope.
 *  The TypeScript side of the same rule is billingNetMinor. */
export const BILLING_NET = sql`CASE WHEN pl.kind = 'SERVICE'
  THEN COALESCE(il.amount_minor::bigint, il.quantity::bigint * il.unit_price_minor)
  ELSE il.quantity::bigint * il.unit_price_minor END`;

/** Roles allowed to turn an approved requisition into a purchase order. */
export const ORDER_ROLES: ReadonlySet<string> = new Set(["MANAGER", "FINANCE", "ADMIN"]);

/** One guard for every path that writes requisition lines: the total must fit the integer column. */
export function assertTotalWithinLimit(lines: readonly { quantity: number; unitPriceMinor: number }[]) {
  if (!totalWithinLimit(lines)) {
    throw new DomainError("VALIDATION", `total must be at most ${MAX_TOTAL_MINOR} minor units`);
  }
}

export type DbOrTx = typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0];

function withToken(payload: Record<string, unknown> | undefined) {
  const token = currentTokenAttribution();
  if (!token || (payload && "token" in payload)) return payload;
  return { ...payload, token };
}

export async function audit(
  tx: DbOrTx,
  entityType: string,
  entityId: string,
  action: string,
  actorUserId?: string | null,
  payload?: Record<string, unknown>,
) {
  await tx.insert(auditEvents).values({
    entityType,
    entityId,
    action,
    actorUserId: actorUserId ?? null,
    payload: withToken(payload),
  });
}

type PgError = { code?: string; constraint?: string };

export function pgError(error: unknown): PgError {
  return (error as { cause?: PgError }).cause ?? (error as PgError);
}

export function pgErrorCode(error: unknown): string | undefined {
  return (error as PgError).code ?? pgError(error).code;
}

type TxCallback = Parameters<typeof db.transaction>[0];
export type Tx = Parameters<TxCallback>[0];
