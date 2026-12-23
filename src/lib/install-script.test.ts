import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

// Stands in for Docker: records every argument, answers the user counts from FAKE_USERS (before the
// app starts) and 1 for the new account.
const FAKE_DOCKER = `#!/bin/sh
echo "$*" >> "$FAKE_LOG"
case "$*" in
  "compose up --help") echo "      --wait   Wait for services" ;;
  "compose up"*) exit "\${FAKE_UP:-0}" ;;
  "compose exec -T db"*)
    sql=$(cat)
    [ -z "\${FAKE_QUERY_FAILS:-}" ] || exit 1
    case $sql in
      *to_regclass*) echo t ;;
      *WHERE*) echo "$sql" >> "$FAKE_LOG"; echo 1 ;;
      *) echo "\${FAKE_USERS:-0}" ;;
    esac ;;
esac
`;
const SECRET = "the-value-the-user-wrote-the-value";
let dir: string;
const envPath = () => path.join(dir, ".env");
const readEnv = () => readFileSync(envPath(), "utf8");
const mode = () => statSync(envPath()).mode & 0o777;
/** Replaces a tool the script calls. */
const fakeTool = (name: string, body: string) => writeFileSync(path.join(dir, "bin", name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
const dockerLog = () => readFileSync(path.join(dir, "docker.log"), "utf8");

function install(vars: Record<string, string> = {}) {
  const run = spawnSync("sh", ["scripts/install.sh"], {
    cwd: dir,
    encoding: "utf8",
    env: { PATH: `${path.join(dir, "bin")}:${process.env.PATH}`, FAKE_LOG: path.join(dir, "docker.log"), ...vars } as unknown as NodeJS.ProcessEnv,
    input: "",
  });
  return { code: run.status, out: run.stdout, err: run.stderr };
}

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "hexprocure-install-"));
  mkdirSync(path.join(dir, "bin"));
  mkdirSync(path.join(dir, "scripts"));
  copyFileSync("scripts/install.sh", path.join(dir, "scripts/install.sh"));
  writeFileSync(path.join(dir, "bin/docker"), FAKE_DOCKER, { mode: 0o755 });
  writeFileSync(path.join(dir, "docker.log"), "");
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("scripts/install.sh", () => {
  it("writes .env on a new install and shows the password once, on stdout only", () => {
    writeFileSync(envPath(), "# AUTH_SECRET=old\nAUTH_SECRET=\nSMTP_URL=smtp://mail", { mode: 0o644 });
    const { code, out, err } = install({ APP_PORT: "8080" });
    expect(code).toBe(0);
    const password = /^Password: ([0-9a-f]{24})$/m.exec(out)![1];
    expect(readEnv()).toMatch(/^# AUTH_SECRET=old\nSMTP_URL=smtp:\/\/mail\n/);
    expect(readEnv().match(/^AUTH_SECRET=[0-9a-f]{64}$/gm)).toHaveLength(1);
    expect(readEnv()).toContain(`HEXPROCURE_FIRST_ADMIN_PASSWORD=${password}\n`);
    expect(readEnv()).toContain("APP_PORT=8080\n");
    expect(mode()).toBe(0o600);
    expect(out).toContain("URL: http://localhost:8080\nEmail: admin@example.com\n");
    expect(out.split(password)).toHaveLength(2);
    expect(err + dockerLog()).not.toContain(password);
    expect(err).toContain("install: warning:");
  });

  it("keeps and uses the first ADMIN values the user wrote", () => {
    writeFileSync(envPath(), 'HEXPROCURE_FIRST_ADMIN_EMAIL="Me@my.org"\nHEXPROCURE_FIRST_ADMIN_PASSWORD=my-own-pass\nAPP_PORT="8081"\n');
    const { code, out } = install();
    expect(code).toBe(0);
    expect(readEnv()).toMatch(/^HEXPROCURE_FIRST_ADMIN_EMAIL="Me@my.org"\nHEXPROCURE_FIRST_ADMIN_PASSWORD=my-own-pass\nAPP_PORT="8081"\nAUTH_SECRET=[0-9a-f]{64}\n$/);
    expect(out).toContain("URL: http://localhost:8081\nEmail: Me@my.org\n");
    expect(out).not.toContain("my-own-pass");
    expect(dockerLog()).toContain("lower('Me@my.org')");
  });

  it.each([SECRET, `"#${SECRET}"`, `  ${SECRET}`])("starts an installed stack and leaves the file alone: AUTH_SECRET=%s", (value) => {
    const before = `AUTH_SECRET=${value}\nHEXPROCURE_FIRST_ADMIN_PASSWORD=first-pass\n`;
    writeFileSync(envPath(), before, { mode: 0o644 });
    const { code, out } = install();
    expect(code).toBe(0);
    expect(out).toMatch(/^already installed$/m);
    expect(out).toContain("first sign-in is in .env");
    expect(out).not.toContain("first-pass");
    expect(readEnv()).toBe(before);
    expect(mode()).toBe(0o600);
  });

  it("says so when an installed stack does not start", () => {
    writeFileSync(envPath(), `AUTH_SECRET=${SECRET}\n`);
    expect(install({ FAKE_UP: "1" })).toMatchObject({ code: 1, err: expect.stringMatching(/^install: the stack did not start/m) });
  });

  it("refuses a file it cannot read", () => {
    writeFileSync(envPath(), `AUTH_SECRET=${SECRET}\n`);
    chmodSync(envPath(), 0o000);
    const { code, err } = install();
    chmodSync(envPath(), 0o600);
    expect({ code, err }).toEqual({ code: 1, err: "install: cannot read .env\n" });
    expect(readEnv()).toBe(`AUTH_SECRET=${SECRET}\n`);
  });

  it.each([
    `AUTH_SECRET=${SECRET}\nAUTH_SECRET=\n`,
    `export AUTH_SECRET=${SECRET}\n`,
    ` AUTH_SECRET=${SECRET}\n`,
    `AUTH_SECRET: ${SECRET}\n`,
    "AUTH_SECRET= # openssl rand -hex 32\n",
    `AUTH_SECRET="${SECRET}\n`,
  ])("refuses a form it does not understand and changes nothing: %j", (content) => {
    writeFileSync(envPath(), content, { mode: 0o644 });
    const { code, out, err } = install();
    expect(code).toBe(1);
    expect(out).toBe("");
    expect(err).toMatch(/^install: .*AUTH_SECRET.*\n$/);
    expect(err).not.toContain(SECRET);
    expect(readEnv()).toBe(content);
  });

  it("refuses a shell value that differs from the one in .env", () => {
    const content = "HEXPROCURE_FIRST_ADMIN_EMAIL=me@my.org\nAPP_PORT=8080\n";
    writeFileSync(envPath(), content);
    for (const vars of [{ APP_PORT: "9090" }, { HEXPROCURE_FIRST_ADMIN_EMAIL: "you@my.org" }]) {
      expect(install(vars as unknown as Record<string, string>).err).toMatch(/^install: .* in the shell and .* in \.env/);
    }
    expect(readEnv()).toBe(content);
  });

  it("refuses an email with two @ before it writes anything", () => {
    expect(install({ HEXPROCURE_FIRST_ADMIN_EMAIL: "a@b@c.d" }).code).toBe(1);
    expect(existsSync(envPath())).toBe(false);
  });

  it("creates no account in a database that has users and drops the sign-in it wrote", () => {
    const { code, out } = install({ FAKE_USERS: "2" });
    expect(code).toBe(0);
    expect(out).toContain("already has users");
    expect(out).not.toMatch(/^(Email|Password):/m);
    expect(readEnv()).toMatch(/^AUTH_SECRET=[0-9a-f]{64}\n$/);
    expect(mode()).toBe(0o600);
  });

  it("makes the random values on the host, without openssl or a container", () => {
    fakeTool("openssl", "exit 1");
    expect(install().code).toBe(0);
    expect(readEnv()).toMatch(/^AUTH_SECRET=[0-9a-f]{64}$/m);
    expect(dockerLog()).not.toMatch(/^run/m);
  });

  it.each(["long$word123", "'long$word123'", "long\\word123", "long\"word123", "long'word123", "long word123", "longword #123"])(
    "refuses a first ADMIN password that Compose can change: %s",
    (value) => {
      const content = `HEXPROCURE_FIRST_ADMIN_PASSWORD=${value}\n`;
      writeFileSync(envPath(), content);
      const { code, out, err } = install({ HEXPROCURE_FIRST_ADMIN_EMAIL: "me@my.org" });
      expect({ code, out }).toEqual({ code: 1, out: "" });
      expect(err).toMatch(/^install: HEXPROCURE_FIRST_ADMIN_PASSWORD .*\n$/);
      expect(err).not.toContain("word");
      expect(readEnv()).toBe(content);
    },
  );

  it("reads APP_PORT without the comment behind it", () => {
    writeFileSync(envPath(), `AUTH_SECRET=${SECRET}\nAPP_PORT=8080  # nginx\n`);
    expect(install()).toMatchObject({ code: 0, out: expect.stringContaining("URL: http://localhost:8080\n") });
    expect(readEnv()).toContain("APP_PORT=8080  # nginx\n");
  });

  it.each(["kill -INT $PPID", "kill -TERM $PPID", "kill -HUP $PPID", ":"])(
    "leaves no copy of .env when it stops in the middle, and the next run completes: %s",
    (stop) => {
      writeFileSync(envPath(), "SMTP_URL=smtp://mail\n");
      fakeTool("mv", `if grep -q '^AUTH_SECRET=' "$2"; then ${stop}; exit 1; fi\nexec /bin/mv "$@"`);
      const stopped = install();
      expect(stopped.code).not.toBe(0);
      expect(stopped.out).toBe("");
      expect(readdirSync(dir).filter((name) => name.startsWith(".env"))).toEqual([".env"]);
      const kept = /^SMTP_URL=smtp:\/\/mail\n(?:.*\n)*HEXPROCURE_FIRST_ADMIN_PASSWORD=[0-9a-f]{24}\n$/.exec(readEnv())![0];

      rmSync(path.join(dir, "bin/mv"));
      const { code, out } = install();
      expect(code).toBe(0);
      expect(out).toMatch(/^Password: the one in \.env$/m);
      expect(readEnv().replace(/AUTH_SECRET=[0-9a-f]{64}\n$/, "")).toBe(kept);
    },
  );

  it("starts over after a database query that fails", () => {
    const failed = install({ FAKE_QUERY_FAILS: "1" });
    expect(failed).toMatchObject({ code: 1, out: "", err: expect.stringMatching(/^install: the database did not answer/m) });
    expect(readEnv()).toBe("");
    expect(install({ FAKE_USERS: "2" })).toMatchObject({ code: 0, out: expect.stringContaining("already has users") });
    expect(readEnv()).toMatch(/^AUTH_SECRET=[0-9a-f]{64}\n$/);
  });
});
