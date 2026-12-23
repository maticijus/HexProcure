import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Client } from "pg";
import { users } from "@/lib/db/schema";
import { hashPassword } from "@/lib/auth";
import { parsePassword } from "./auth-tokens";
import { audit, DomainError } from "./p2p/shared";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

type Env = Record<string, string | undefined>;

/** Creates the one ADMIN of a new install. A table with any user, deactivated ones too, is left alone,
 *  so the two variables cannot add an account later. It uses its own connection with a time limit:
 *  a database that never answers must not take connections from the pool that serves requests. */
export async function createFirstAdmin(env: Env = process.env, timeoutMs = 10_000): Promise<void> {
  const rawEmail = env.HEXPROCURE_FIRST_ADMIN_EMAIL;
  const password = env.HEXPROCURE_FIRST_ADMIN_PASSWORD;
  if (!rawEmail || !password) return;

  const client = new Client({
    connectionString: env.DATABASE_URL ?? process.env.DATABASE_URL,
    connectionTimeoutMillis: timeoutMs,
    query_timeout: timeoutMs,
  });
  // A lost connection also rejects the query in flight; without a listener the event would end the process.
  client.on("error", () => {});
  try {
    await client.connect();
    const created = await drizzle(client).transaction(async (tx) => {
      await tx.execute(sql.raw(`SET LOCAL lock_timeout = ${Math.ceil(timeoutMs / 2)}`));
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
  } finally {
    // Not awaited: a silent database would never confirm the close.
    void client.end().catch(() => {});
  }
}

/** The driver error code only. The message and the parameters can hold the password hash. */
function errorCode(error: unknown): string {
  for (let e = error; e instanceof Error; e = e.cause) {
    if ("code" in e && typeof e.code === "string") return e.code;
  }
  return "no code, often a database that does not answer";
}

/** Runs the step until the database has answered. Never rejects, so startup does not wait for it. */
export async function startFirstAdmin(env: Env = process.env, { retryMs = 3_000, timeoutMs = 10_000 } = {}): Promise<void> {
  let lastCode = "";
  for (;;) {
    try {
      return await createFirstAdmin(env, timeoutMs);
    } catch (error) {
      if (error instanceof DomainError) {
        console.error(`[first-admin] no account created: ${error.message}. Correct the HEXPROCURE_FIRST_ADMIN_ variables and start the app again with the new values.`);
        return;
      }
      const code = errorCode(error);
      if (code !== lastCode) console.error(`[first-admin] database error, retrying: ${code}`);
      lastCode = code;
    }
    await new Promise((resolve) => setTimeout(resolve, retryMs).unref());
  }
}
