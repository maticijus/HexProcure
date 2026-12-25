// The replay: an agent token with limits drives the app through the MCP server. One command, see docs/agent-replay.md.
//   npm run replay:agent     (needs a demo database, `npm run build` and the build of services/mcp)
import "dotenv/config";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { createInterface } from "node:readline";
import { assertDemoDatabase } from "../src/lib/demo/guard";

const HEALTH_TIMEOUT_MS = 60_000;
const STOP_TIMEOUT_MS = 10_000;

const port = Number(process.env.REPLAY_PORT || 3099);
const base = `http://127.0.0.1:${port}`;
let token = "";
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

const answers = () => fetch(`${base}/api/health`).then((r) => r.ok, () => false);
const listening = () => fetch(`${base}/api/health`).then(() => true, () => false);

async function startServer() {
  if (await listening()) throw new Error(`port ${port} is already in use; set REPLAY_PORT to a free one`);
  // loopback only: the demo users have a public password
  // an empty value, not a deleted one: Next would fill a missing variable from a .env file
  const server = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "-H", "127.0.0.1", "-p", String(port)], {
    env: { ...process.env, SMTP_URL: "" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  children.push(server);
  let log = "";
  for (const stream of [server.stdout, server.stderr]) stream.on("data", (chunk) => (log += chunk));
  const deadline = Date.now() + HEALTH_TIMEOUT_MS;
  while (!(await answers())) {
    if (exited(server) || Date.now() > deadline) throw new Error(`the server did not answer /api/health:\n${log}`);
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  return { server, log: () => log };
}

function runDriver(): Promise<number> {
  const { PATH, HOME, HEXPROCURE_DEMO_PASSWORD } = process.env;
  const driver = spawn(process.execPath, ["--import", "tsx", "services/mcp/scripts/replay.ts"], {
    env: { PATH, HOME, HEXPROCURE_DEMO_PASSWORD, HEXPROCURE_URL: base, HEXPROCURE_TOKEN: token } as unknown as NodeJS.ProcessEnv,
    stdio: ["ignore", "pipe", "pipe"],
  });
  children.push(driver);
  createInterface({ input: driver.stdout }).on("line", (line) => console.log(scrub(line)));
  createInterface({ input: driver.stderr }).on("line", (line) => console.error(scrub(line)));
  return new Promise((resolve) => driver.once("close", (code) => resolve(code ?? 1)));
}

async function main() {
  // Both builds are checked before the seed truncates anything.
  if (!existsSync(".next/BUILD_ID")) throw new Error("the app is not built (.next is missing). Run: npm run build");
  if (!existsSync("services/mcp/dist/index.js")) {
    throw new Error("the MCP server is not built (services/mcp/dist is missing). Run: cd services/mcp && npm ci --ignore-scripts && npm run build");
  }
  assertDemoDatabase(process.env);
  delete process.env.SMTP_URL;
  // Imported after the guard so a refused run never opens a connection.
  const { runDemoSeed } = await import("../src/lib/demo/demo-seed");
  const { pool } = await import("../src/lib/db");
  try {
    token = (await runDemoSeed({ password: process.env.HEXPROCURE_DEMO_PASSWORD || "password123" })).agentToken;
  } finally {
    await pool.end();
  }
  const { server, log } = await startServer();
  try {
    process.exitCode = await runDriver();
    if (process.exitCode !== 0 && log()) console.error(scrub(`server output:\n${log()}`));
  } finally {
    await stop(server);
  }
}

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => void Promise.all(children.map(stop)).then(() => process.exit(1)));
}

main().catch(async (error) => {
  console.error(scrub(`replay: ${error instanceof Error ? error.message : error}`));
  await Promise.all(children.map(stop));
  process.exit(1);
});
