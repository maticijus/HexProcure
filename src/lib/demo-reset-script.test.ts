import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

// Stands in for Docker: records every argument and answers `config` with FAKE_CONFIG.
const FAKE_DOCKER = `#!/bin/sh
echo "$*" >> "$FAKE_LOG"
case "$*" in
  *" --profile seed config") printf '%s\\n' "$FAKE_CONFIG" ;;
  *" run "*) exit "\${FAKE_SEED:-0}" ;;
esac
`;
const DEMO_CONFIG = `name: hexprocure-demo
services:
  app:
    environment:
      DATABASE_URL: postgres://hexprocure:hexprocure@db:5432/hexprocure_demo
      HEXPROCURE_DEMO: "1"`;

let dir: string;
const log = () => readFileSync(path.join(dir, "docker.log"), "utf8").split("\n").filter(Boolean);
const run = (vars: Record<string, string> = {}, args: string[] = []) => {
  const done = spawnSync("sh", [path.join(dir, "scripts/demo-reset.sh"), ...args], {
    cwd: tmpdir(), // cron starts elsewhere
    encoding: "utf8",
    env: { PATH: `${path.join(dir, "bin")}:${process.env.PATH}`, FAKE_LOG: path.join(dir, "docker.log"), FAKE_CONFIG: DEMO_CONFIG, ...vars } as unknown as NodeJS.ProcessEnv,
  });
  return { code: done.status, out: done.stdout, err: done.stderr };
};

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "hexprocure-demo-"));
  mkdirSync(path.join(dir, "bin"));
  mkdirSync(path.join(dir, "scripts"));
  copyFileSync("scripts/demo-reset.sh", path.join(dir, "scripts/demo-reset.sh"));
  writeFileSync(path.join(dir, "bin/docker"), FAKE_DOCKER, { mode: 0o755 });
  writeFileSync(path.join(dir, "docker.log"), "");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("scripts/demo-reset.sh", () => {
  it("stops the app, reseeds and starts it, always on the demo project and file", () => {
    const { code, err } = run();
    expect(err).toBe("");
    expect(code).toBe(0);
    const calls = log();
    for (const call of calls) expect(call).toMatch(/^compose -p hexprocure-demo -f compose\.demo\.yaml --env-file \.env\.demo /);
    const steps = calls.map((c) => c.split(".env.demo ")[1]);
    expect(steps).toEqual(["--profile seed config", "stop app", "run --rm --build -T seed", "up -d --build --wait app"]);
  });

  it("writes .env.demo once, mode 600, with a generated secret that it never prints", () => {
    const { out, err } = run();
    const file = path.join(dir, ".env.demo");
    const first = readFileSync(file, "utf8");
    expect(first).toMatch(/^AUTH_SECRET=[0-9a-f]{64}\n$/);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(out + err + log().join("\n")).not.toContain(first.slice(12, 76));
    run();
    expect(readFileSync(file, "utf8")).toBe(first);
  });

  it.each([
    ["another project name", DEMO_CONFIG.replace("name: hexprocure-demo", "name: hexprocure")],
    ["a database without demo in its name", DEMO_CONFIG.replace("/hexprocure_demo", "/hexprocure")],
    ["only one service pointing elsewhere", `${DEMO_CONFIG}\n  seed:\n    environment:\n      DATABASE_URL: postgres://hexprocure:hexprocure@db:5432/hexprocure`],
    ["the switch off", DEMO_CONFIG.replace('HEXPROCURE_DEMO: "1"', 'HEXPROCURE_DEMO: "0"')],
  ])("refuses a target with %s and changes nothing", (_, config) => {
    const { code, err } = run({ FAKE_CONFIG: config });
    expect(code).not.toBe(0);
    expect(err).toContain("demo-reset:");
    expect(log().map((c) => c.split(".env.demo ")[1])).toEqual(["--profile seed config"]);
  });

  it("refuses arguments and leaves the app stopped when the seed fails", () => {
    expect(run({}, ["--file", "compose.yaml"]).code).not.toBe(0);
    expect(log()).toEqual([]);
    expect(run({ FAKE_SEED: "1" }).code).not.toBe(0);
    expect(log().some((c) => c.includes(" up "))).toBe(false);
  });
});
