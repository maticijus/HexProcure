// The replay: an agent token with limits drives the app through the MCP server. One command, see docs/agent-replay.md.
//   npm run replay:agent     (needs a demo database, `npm run build` and the build of services/mcp)
import "dotenv/config";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { connect } from "node:net";
import { createInterface } from "node:readline";
import { Client } from "pg";
import { getAuthSecret } from "../src/lib/auth-secret";
import { assertDemoDatabase } from "../src/lib/demo/guard";
import { appTimeZone } from "../src/lib/timezone";

const HEALTH_TIMEOUT_MS = 60_000;
const CALL_TIMEOUT_MS = 5_000;
const DATABASE_TIMEOUT_MS = 10_000;
const STOP_TIMEOUT_MS = 10_000;
const LOG_LINES = 30;

// No outside request, whatever .env holds. The demo mode of the app turns off the webhook, the CSV export, S3, QuickBooks,
// mail, OCR and the model. It does not cover Redis and the upload folder. The seed (imported later) and the server both get
// these values. Empty, not deleted: Next would fill a missing variable from another .env file.
Object.assign(process.env, { HEXPROCURE_DEMO: "1", SMTP_URL: "", REDIS_URL: "", DATA_DIR: ".data/uploads" });

const port = Number(process.env.REPLAY_PORT || 3099);
const base = `http://127.0.0.1:${port}`;
let token = "";
let serverLog = "";
let stopping = false;
const scrub = (text: string) => (token ? text.split(token).join("<token>") : text);
const children: ChildProcess[] = [];

const exited = (child: ChildProcess) => child.exitCode !== null || child.signalCode !== null;

async function stop(child: ChildProcess) {
  if (exited(child)) return;
  const gone = new Promise((resolve) => child.once("exit", resolve));
  child.kill("SIGTERM");
  const force = setTimeout(() => child.kill("SIGKILL"), STOP_TIMEOUT_MS);
  await gone;
  clearTimeout(force);
}
const stopAll = () => Promise.all(children.map(stop));

/** Only a refused connection means free: a listener that accepts and never answers has the port too. */
const assertPortFree = () =>
  new Promise<void>((resolve, reject) => {
    const probe = connect(port, "127.0.0.1");
    const taken = () => {
      probe.destroy();
      reject(new Error(`port ${port} is already in use; set REPLAY_PORT to a free one`));
    };
    probe.setTimeout(CALL_TIMEOUT_MS, taken);
    probe.once("connect", taken);
    probe.once("error", (error: NodeJS.ErrnoException) => (error.code === "ECONNREFUSED" ? resolve() : taken()));
  });

/** The driver error only: the message around it holds the whole statement and its parameters. */
function databaseError(what: string, error: unknown, hint = ""): Error {
  let cause = error as Error & { code?: string };
  while (cause.cause instanceof Error) cause = cause.cause;
  if (cause.code === "42P01" || cause.code === "42703") {
    return new Error(`the database has no tables, or old ones (${cause.code}). Run: node --env-file=.env scripts/migrate.mjs`);
  }
  return new Error(`${what} (${cause.code ?? cause.message})${hint}`);
}

/** Empties the database, fills it with the demo data and returns the token of the agent. */
async function seed(): Promise<string> {
  const client = new Client({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: DATABASE_TIMEOUT_MS });
  // host and name as the driver reads them from the URL, never the URL itself
  console.log(`replay: emptying and seeding database "${client.database}" on ${client.host}`);
  try {
    await client.connect();
    await client.end();
  } catch (error) {
    throw databaseError("the database cannot be opened", error, ". Start it and check DATABASE_URL");
  }
  // Imported after the checks, so a refused run never opens a connection.
  const { runDemoSeed } = await import("../src/lib/demo/demo-seed");
  const { pool } = await import("../src/lib/db");
  try {
    return (await runDemoSeed({ password: process.env.HEXPROCURE_DEMO_PASSWORD || "password123" })).agentToken;
  } catch (error) {
    throw databaseError("the seed failed", error);
  } finally {
    await pool.end();
  }
}

const answers = () => fetch(`${base}/api/health`, { signal: AbortSignal.timeout(CALL_TIMEOUT_MS) }).then((r) => r.ok, () => false);

async function startServer() {
  // loopback only: the demo users have a public password
  const server = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "-H", "127.0.0.1", "-p", String(port)], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  children.push(server);
  for (const stream of [server.stdout, server.stderr]) stream.on("data", (chunk) => (serverLog += chunk));
  const deadline = Date.now() + HEALTH_TIMEOUT_MS;
  while (!(await answers())) {
    if (exited(server)) throw new Error("the server ended before it answered /api/health");
    if (Date.now() > deadline) throw new Error(`the server did not answer /api/health in ${HEALTH_TIMEOUT_MS / 1000} s`);
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

/** Prints the ok lines and throws the FAILED line, so that it can be printed last. */
async function runDriver() {
  const { PATH, HOME, HEXPROCURE_DEMO_PASSWORD } = process.env;
  const driver = spawn(process.execPath, ["--import", "tsx", "services/mcp/scripts/replay.ts"], {
    env: { PATH, HOME, HEXPROCURE_DEMO_PASSWORD, HEXPROCURE_URL: base, HEXPROCURE_TOKEN: token } as unknown as NodeJS.ProcessEnv,
    stdio: ["ignore", "pipe", "pipe"],
  });
  children.push(driver);
  let failed = "";
  createInterface({ input: driver.stdout }).on("line", (line) => {
    if (line.startsWith("FAILED ")) failed = line;
    else console.log(scrub(line));
  });
  createInterface({ input: driver.stderr }).on("line", (line) => console.error(scrub(line)));
  const code = await new Promise((resolve) => driver.once("close", resolve));
  if (code !== 0) throw new Error(failed || `the driver ended with ${code}`);
}

async function main() {
  // Everything that can fail without the database comes before the seed, which empties it.
  if (!existsSync(".next/BUILD_ID")) throw new Error("the app is not built (.next is missing). Run: npm run build");
  if (!existsSync("services/mcp/dist/index.js")) {
    throw new Error("the MCP server is not built (services/mcp/dist is missing). Run: cd services/mcp && npm ci --ignore-scripts && npm run build");
  }
  assertDemoDatabase(process.env);
  getAuthSecret(); // the server reads these two at its start
  appTimeZone();
  await assertPortFree();
  token = await seed();
  await startServer();
  await runDriver();
}

async function fail(error: unknown) {
  if (stopping) return; // the signal has printed its line
  await stopAll();
  if (serverLog) console.error(scrub(`the last lines of the server log:\n${serverLog.trim().split("\n").slice(-LOG_LINES).join("\n")}`));
  const message = scrub(error instanceof Error ? error.message : String(error));
  if (message.startsWith("FAILED ")) console.log(message);
  else console.error(`replay: ${message}`);
  process.exitCode = 1;
}

for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
  process.once(signal, () => {
    stopping = true;
    const gone = stopAll(); // before the line: after SIGHUP the terminal may be gone
    console.error(`replay: stopped by ${signal}`);
    void gone.then(() => process.exit(1));
  });
}

main().then(stopAll, fail);
