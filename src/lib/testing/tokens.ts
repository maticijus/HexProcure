import { randomBytes } from "node:crypto";
import { db } from "@/lib/db";
import { apiTokens } from "@/lib/db/schema";
import { hashToken } from "@/lib/services/api-tokens";
import { LEGACY_FULL_SCOPE } from "@/domain/scopes";

/** A token as the 0014 backfill leaves old ones: legacy:full. The service no longer mints these. */
export async function legacyToken(userId: string) {
  const plaintext = `hxp_${randomBytes(32).toString("base64url")}`;
  const [row] = await db
    .insert(apiTokens)
    .values({ name: "legacy", tokenHash: hashToken(plaintext), userId, scopes: [LEGACY_FULL_SCOPE] })
    .returning();
  return { id: row.id, plaintext };
}
