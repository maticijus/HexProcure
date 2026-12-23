import { describe, it, expect } from "vitest";
import { spawnSync } from "node:child_process";
import { assertE2eDatabase } from "./e2e-database";

// Port 1 answers nothing, so a query that got through would fail differently.
const url = (name: string) => `postgresql://someone:not-a-secret@127.0.0.1:1/${name}`;
const RULE = /database named hexprocure_e2e.*\.env\.e2e/;

describe("assertE2eDatabase", () => {
  it.each([["hexprocure_e2e"], ["hexprocure_e2e_x"]])("accepts %s", (name) => {
    expect(() => assertE2eDatabase(url(name))).not.toThrow();
  });

  it.each([
    ["a normal database", url("hexprocure_dev")],
    ["the vitest database", url("hexprocure_test")],
    ["an empty value", ""],
    ["no value", undefined],
    ["a value that is no URL", "not-a-secret"],
  ])("refuses %s without printing it", (_label, value) => {
    expect(() => assertE2eDatabase(value)).toThrow(RULE);
    expect(() => assertE2eDatabase(value)).not.toThrow(/not-a-secret|127\.0\.0\.1/);
  });

  it.each([["scripts/e2e-seed.ts"], ["tests/e2e/global-setup.ts"]])("%s refuses before its first write", (file) => {
    const args = file.startsWith("tests/") ? ["tsx", "-e", `require("./${file}").default()`] : ["tsx", file];
    const run = spawnSync("npx", args, {
      encoding: "utf8",
      env: { ...process.env, DATABASE_URL: url("hexprocure_dev") },
      timeout: 60_000,
    });
    const output = run.stdout + run.stderr;
    expect(run.status).not.toBe(0);
    expect(output).toMatch(RULE);
    expect(output).not.toMatch(/not-a-secret|127\.0\.0\.1:1/);
  }, 90_000);
});
