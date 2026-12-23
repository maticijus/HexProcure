import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

// Stands in for Docker: records every argument, answers `config` with FAKE_CONFIG and `ps` with FAKE_FILES
// (the Compose file label of each container of the project).
const FAKE_DOCKER = `#!/bin/sh
echo "$*" >> "$FAKE_LOG"
case "$*" in
  "ps "*) [ -z "$FAKE_FILES" ] || printf '%s\\n' "$FAKE_FILES" ;;
  *" --profile seed config") printf '%s\\n' "$FAKE_CONFIG"; [ -z "$FAKE_STDERR" ] || { cat .env.demo >&2; exit 1; } ;;
  *" --profile seed build") exit "\${FAKE_BUILD:-0}" ;;
  *" run "*) exit "\${FAKE_SEED:-0}" ;;
esac
`;
const DEMO_CONFIG = `name: hexprocure-demo
services:
  app:
    environment:
      DATABASE_URL: postgres://hexprocure:hexprocure@db:5432/hexprocure_demo
      HEXPROCURE_DEMO: "1"
  seed:
    environment:
      DATABASE_URL: postgres://hexprocure:hexprocure@db:5432/hexprocure_demo
      HEXPROCURE_DEMO: "1"`;
const STEPS = ["--profile seed build", "stop app", "run --rm -T seed", "up -d --no-build --wait app"];

let dir: string;
const log = () => readFileSync(path.join(dir, "docker.log"), "utf8").split("\n").filter(Boolean);
// what each Compose call does, after the fixed project, file and env file
const steps = () => log().filter((c) => c.startsWith("compose ")).map((c) => c.split(".env.demo ")[1]);
const envFile = () => path.join(dir, ".env.demo");
const lock = () => path.join(dir, ".env.demo.lock");
const run = (vars: Record<string, string> = {}, args: string[] = []) => {
  const done = spawnSync("sh", [path.join(dir, "scripts/demo-reset.sh"), ...args], {
    cwd: tmpdir(), // cron starts elsewhere
    encoding: "utf8",
    env: { PATH: `${path.join(dir, "bin")}:${process.env.PATH}`, FAKE_LOG: path.join(dir, "docker.log"), FAKE_CONFIG: DEMO_CONFIG, FAKE_FILES: "", FAKE_STDERR: "", ...vars } as unknown as NodeJS.ProcessEnv,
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
  it("builds first, then stops the app, reseeds and starts it, always on the demo project and file", () => {
    const { code, err } = run();
    expect(err).toBe("");
    expect(code).toBe(0);
    for (const call of log()) {
      expect(call).toMatch(/^compose -p hexprocure-demo -f compose\.demo\.yaml --env-file \.env\.demo |^ps .*label=com\.docker\.compose\.project=hexprocure-demo /);
    }
    expect(steps()).toEqual(["--profile seed config", ...STEPS]);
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
    ["a database without demo in its name", DEMO_CONFIG.replaceAll("/hexprocure_demo", "/hexprocure")],
    ["only one service pointing elsewhere", `${DEMO_CONFIG}\n  worker:\n    environment:\n      DATABASE_URL: postgres://hexprocure:hexprocure@db:5432/hexprocure`],
    ["the switch off", DEMO_CONFIG.replaceAll('HEXPROCURE_DEMO: "1"', 'HEXPROCURE_DEMO: "0"')],
    ["the switch off on the app only", DEMO_CONFIG.replace('HEXPROCURE_DEMO: "1"', 'HEXPROCURE_DEMO: "0"')],
  ])("refuses a target with %s and changes nothing", (_, config) => {
    const { code, err } = run({ FAKE_CONFIG: config });
    expect(code).not.toBe(0);
    expect(err).toContain("demo-reset:");
    expect(steps()).toEqual(["--profile seed config"]);
  });

  it("refuses arguments and leaves the app stopped when the seed fails", () => {
    expect(run({}, ["--file", "compose.yaml"]).code).not.toBe(0);
    expect(log()).toEqual([]);
    expect(run({ FAKE_SEED: "1" }).code).not.toBe(0);
    expect(log().some((c) => c.includes(" up "))).toBe(false);
  });

  it("leaves the running app alone when the build fails", () => {
    expect(run({ FAKE_BUILD: "1" }).code).not.toBe(0);
    expect(steps()).toEqual(["--profile seed config", "--profile seed build"]);
  });

  it("sets mode 600 on a file the operator made, and keeps the secret off an unfinished last line", () => {
    writeFileSync(envFile(), "TRUST_PROXY=true\nHEXPROCURE_DEMO_PORT=3200");
    chmodSync(envFile(), 0o644);
    expect(run().code).toBe(0);
    expect(readFileSync(envFile(), "utf8")).toMatch(/^TRUST_PROXY=true\nHEXPROCURE_DEMO_PORT=3200\nAUTH_SECRET=[0-9a-f]{64}\n$/);
    expect(statSync(envFile()).mode & 0o777).toBe(0o600);
    chmodSync(envFile(), 0o644); // the secret is there already
    run();
    expect(statSync(envFile()).mode & 0o777).toBe(0o600);
  });

  it("prints no value of the env file when Compose cannot read it", () => {
    writeFileSync(envFile(), "AUTH_SECRET=invented-value\n");
    const { code, out, err } = run({ FAKE_STDERR: "1" });
    expect(code).not.toBe(0);
    expect(err).toContain("demo-reset:");
    expect(out + err).not.toContain("invented-value");
  });

  it("names docker when it is not on the PATH, and leaves nothing behind", () => {
    const bare = path.join(dir, "bare"); // a CI runner has docker in /usr/bin, so the PATH holds the shell alone
    mkdirSync(bare);
    symlinkSync("/bin/sh", path.join(bare, "sh"));
    const { code, err } = run({ PATH: bare });
    expect(code).not.toBe(0);
    expect(err).toBe("demo-reset: docker is not on the PATH\n");
    expect(existsSync(envFile())).toBe(false);
    expect(existsSync(lock())).toBe(false);
  });

  it("takes a lock, releases it on every exit, and refuses while another run holds it", () => {
    run();
    expect(existsSync(lock())).toBe(false);
    run({ FAKE_SEED: "1" });
    expect(existsSync(lock())).toBe(false);

    writeFileSync(path.join(dir, "docker.log"), "");
    mkdirSync(lock());
    const { code, err } = run();
    expect(code).not.toBe(0);
    expect(err).toContain("another reset is running");
    expect(log()).toEqual([]);
    expect(existsSync(lock())).toBe(true); // not ours to remove
  });

  it("takes over the lock of a killed run", () => {
    mkdirSync(lock());
    const old = Date.now() / 1000 - 3 * 3600;
    utimesSync(lock(), old, old);
    expect(run().code).toBe(0);
    expect(existsSync(lock())).toBe(false);
  });

  it("refuses when containers of the project come from another Compose file", () => {
    const own = "/srv/one/compose.demo.yaml";
    expect(run({ FAKE_FILES: `${own}\n/srv/two/compose.demo.yaml` }).code).toBe(0); // a moved checkout is fine
    for (const other of ["/srv/hexprocure-demo/compose.yaml", `/srv/x/compose.yaml,${own}`]) {
      writeFileSync(path.join(dir, "docker.log"), "");
      const { code, err } = run({ FAKE_FILES: `${own}\n${other}` });
      expect(code, other).not.toBe(0);
      expect(err).toContain("another Compose file");
      expect(steps()).toEqual(["--profile seed config"]);
    }
  });
});

describe("compose.demo.yaml", () => {
  it("limits memory, CPU and log size of app and db", () => {
    const file = readFileSync("compose.demo.yaml", "utf8");
    for (const service of ["app", "db"]) {
      const block = file.match(new RegExp(`^  ${service}:\\n((?:    .*\\n|\\n)+)`, "m"))?.[1] ?? "";
      expect(block, service).toMatch(/^    mem_limit: \d+m$/m);
      expect(block, service).toMatch(/^    cpus: [\d.]+$/m);
      expect(block, service).toMatch(/^    logging: \*logging$/m);
    }
    expect(file).toMatch(/^ {4}max-size: "?\d+m"?$/m);
  });
});
