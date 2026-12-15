type Env = Record<string, string | undefined>;

/** The demo seed truncates every table. It runs only when the operator set the flag
 *  and the database name says it is a demo database. Returns that name. The message
 *  never repeats the connection string, which holds a password. */
export function assertDemoDatabase(env: Env): string {
  if (env.HEXPROCURE_DEMO_SEED !== "1") {
    throw new Error("Refusing to seed: set HEXPROCURE_DEMO_SEED=1 to confirm this is a demo database (all tables are truncated)");
  }
  if (!env.DATABASE_URL) throw new Error("Refusing to seed: DATABASE_URL is not set");
  let name: string;
  try {
    name = decodeURIComponent(new URL(env.DATABASE_URL).pathname.replace(/^\//, ""));
  } catch {
    throw new Error("Refusing to seed: DATABASE_URL is not a valid URL");
  }
  if (!/demo/i.test(name)) {
    throw new Error(`Refusing to seed: database "${name}" has no "demo" in its name`);
  }
  return name;
}
