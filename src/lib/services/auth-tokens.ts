import { createHash, randomBytes } from "node:crypto";
import { and, eq, gt, isNull, lt } from "drizzle-orm";
import { authTokens } from "@/lib/db/schema/auth-tokens";
import { DomainError, type DbOrTx } from "./p2p/shared";

export type AuthTokenPurpose = "PASSWORD_RESET" | "INVITATION";

const TTL_MS: Record<AuthTokenPurpose, number> = {
  PASSWORD_RESET: 60 * 60 * 1000,
  INVITATION: 7 * 24 * 60 * 60 * 1000,
};
const PURGE_AFTER_MS = 30 * 24 * 60 * 60 * 1000;
const MIN_PASSWORD = 8;
const MAX_PASSWORD = 200;

export const hashAuthToken = (token: string): string => createHash("sha256").update(token).digest("hex");

/** Same rule as registration (8 characters) plus an upper bound so scrypt never hashes a huge input. */
export function parsePassword(value: unknown): string {
  if (typeof value !== "string" || value.length < MIN_PASSWORD) throw new DomainError("VALIDATION", `Password must be at least ${MIN_PASSWORD} characters`);
  if (value.length > MAX_PASSWORD) throw new DomainError("VALIDATION", `Password must be at most ${MAX_PASSWORD} characters`);
  return value;
}

/** Issues a token and voids the user's older unused tokens of the same purpose. Run it inside the
 *  transaction that locks the user when a count must hold. The plaintext leaves only through the mail. */
export async function issueAuthToken(
  tx: DbOrTx,
  userId: string,
  purpose: AuthTokenPurpose,
  createdBy: string | null = null,
): Promise<{ token: string; expiresAt: Date }> {
  const now = new Date();
  await tx.delete(authTokens).where(lt(authTokens.expiresAt, new Date(now.getTime() - PURGE_AFTER_MS)));
  await tx
    .update(authTokens)
    .set({ usedAt: now })
    .where(and(eq(authTokens.userId, userId), eq(authTokens.purpose, purpose), isNull(authTokens.usedAt)));
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(now.getTime() + TTL_MS[purpose]);
  await tx.insert(authTokens).values({ userId, purpose, tokenHash: hashAuthToken(token), expiresAt, createdBy });
  return { token, expiresAt };
}

/** One conditional UPDATE: a token is spent only if it is unused, unexpired and of this purpose. */
export async function redeemAuthToken(tx: DbOrTx, token: unknown, purpose: AuthTokenPurpose): Promise<string | null> {
  if (typeof token !== "string" || token.length === 0 || token.length > 200) return null;
  const [row] = await tx
    .update(authTokens)
    .set({ usedAt: new Date() })
    .where(
      and(
        eq(authTokens.tokenHash, hashAuthToken(token)),
        eq(authTokens.purpose, purpose),
        isNull(authTokens.usedAt),
        gt(authTokens.expiresAt, new Date()),
      ),
    )
    .returning({ userId: authTokens.userId });
  return row?.userId ?? null;
}
