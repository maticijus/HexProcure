import { execSync } from "node:child_process";
import { assertE2eDatabase } from "../../src/lib/testing/e2e-database";

export default function globalSetup() {
  const env = { ...process.env } as NodeJS.ProcessEnv;
  assertE2eDatabase(env.DATABASE_URL);
  execSync("node scripts/migrate.mjs", { stdio: "inherit", env });
  execSync("npx tsx scripts/e2e-seed.ts", { stdio: "inherit", env });
}
