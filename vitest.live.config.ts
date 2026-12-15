import { defineConfig } from "vitest/config";
import { config } from "dotenv";
import path from "path";

// dotenv never overrides an existing variable: shell wins, then .env.test, then .env.qbo-live.
config({ path: ".env.test", quiet: true });
config({ path: ".env.qbo-live", quiet: true });

export default defineConfig({
  test: {
    environment: "node",
    reporters: ["verbose"],
    include: ["tests/live/**/*.test.ts"],
    setupFiles: ["./scripts/test-env.ts"],
    fileParallelism: false,
    testTimeout: 60_000,
  },
  resolve: {
    alias: { "@": path.resolve(__dirname, "src") },
  },
});
