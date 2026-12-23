import { describe, it, expect } from "vitest";
import { spawnSync } from "node:child_process";

describe("the test setup", () => {
  it("refuses an exported database that is not a test database, without printing the URL", () => {
    const run = spawnSync("npx", ["vitest", "run", "src/lib/testing/seed.test.ts"], {
      encoding: "utf8",
      // Port 1 answers nothing, so a query that got through would fail differently.
      env: { ...process.env, DATABASE_URL: "postgresql://someone:not-a-secret@127.0.0.1:1/hexprocure_dev" },
      timeout: 60_000,
    });
    const output = run.stdout + run.stderr;
    expect(run.status).not.toBe(0);
    expect(output).toMatch(/Tests only run against a database named hexprocure_test/);
    expect(output).not.toMatch(/not-a-secret|127\.0\.0\.1:1/);
  }, 90_000);
});
