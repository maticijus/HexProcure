import { defineConfig } from "@playwright/test";
import { config } from "dotenv";
import path from "node:path";
import { testIban } from "./src/lib/testing/iban";

config({ path: ".env.e2e" });

const PORT = Number(process.env.E2E_PORT ?? 3100);
const baseURL = process.env.E2E_BASE_URL ?? `http://localhost:${PORT}`;

// E2E_LOCALE=pirate runs only tests/e2e/pirate.spec.ts against a server started with that locale.
const locale = process.env.E2E_LOCALE ?? "en";

const webServerEnv: Record<string, string> = {
  HEXPROCURE_LOCALE: locale,
  DATABASE_URL: process.env.DATABASE_URL!,
  AUTH_SECRET: process.env.AUTH_SECRET!,
  INTEGRATION_ENC_KEY: process.env.INTEGRATION_ENC_KEY ?? "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
  NODE_ENV: "production",
  // The suite signs in about 19 times within a minute from one address; the
  // production default of 10 would block it. The mutations also pass the
  // production default of 60 per minute. Both limits are raised for the suite.
  // Override with RATE_LIMIT_AUTH_PER_MIN and RATE_LIMIT_MUTATION_PER_MIN.
  RATE_LIMIT_AUTH_PER_MIN: process.env.RATE_LIMIT_AUTH_PER_MIN ?? "1000",
  RATE_LIMIT_MUTATION_PER_MIN: process.env.RATE_LIMIT_MUTATION_PER_MIN ?? "1000",
  PAYMENT_DEBTOR_NAME: "Hex E2E Buyer",
  PAYMENT_DEBTOR_IBAN: testIban("DE", "000000000000000002"),
};
for (const key of [
  "RATE_LIMIT_AUTH_PER_MIN",
  "RATE_LIMIT_MUTATION_PER_MIN",
  "RATE_LIMIT_READ_PER_MIN",
  "INTEGRATION_OCR_URL",
]) {
  if (process.env[key]) webServerEnv[key] = process.env[key]!;
}

export default defineConfig({
  testDir: path.join(__dirname, "tests/e2e"),
  ...(locale === "en" ? { testIgnore: /pirate\.spec\.ts/ } : { testMatch: /pirate\.spec\.ts/ }),
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
  use: {
    baseURL,
    trace: "retain-on-failure",
  },
  globalSetup: path.join(__dirname, "tests/e2e/global-setup.ts"),
  webServer: {
    command: `npx next start -p ${PORT}`,
    url: `${baseURL}/api/health`,
    reuseExistingServer: !process.env.CI,
    env: webServerEnv,
    timeout: 60_000,
  },
});
