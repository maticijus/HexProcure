import { sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { users } from "@/lib/db/schema";
import { hashPassword } from "@/lib/auth";
import { parsePassword } from "./auth-tokens";
import { audit, DomainError } from "./p2p/shared";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Creates the one ADMIN of a new install. A table with any user, deactivated ones too, is left alone,
 *  so the two variables cannot add an account later. */
export async function createFirstAdmin(env: Record<string, string | undefined> = process.env): Promise<void> {
  const rawEmail = env.HEXPROCURE_FIRST_ADMIN_EMAIL;
  const password = env.HEXPROCURE_FIRST_ADMIN_PASSWORD;
  if (!rawEmail || !password) return;

  try {
    const created = await db.transaction(async (tx) => {
      // Two nodes starting together queue here; the second then sees the first one's row.
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('first_admin'))`);
      const [existing] = await tx.select({ id: users.id }).from(users).limit(1);
      if (existing) return false;
      const email = rawEmail.toLowerCase();
      if (email.length > 254 || !EMAIL_RE.test(email)) throw new DomainError("VALIDATION", "A valid email is required");
      const passwordHash = hashPassword(parsePassword(password));
      const [user] = await tx
        .insert(users)
        .values({ name: "Administrator", email, role: "ADMIN", passwordHash })
        .returning({ id: users.id });
      await audit(tx, "user", user.id, "USER_CREATED", null, { email, role: "ADMIN" });
      return true;
    });
    if (created) console.log("[first-admin] created the first ADMIN account");
  } catch (error) {
    if (error instanceof DomainError) throw error;
    // A driver error carries the query parameters, which include the password hash; keep it out of logs.
    throw new Error("The first ADMIN could not be created");
  }
}
