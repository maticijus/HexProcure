import { describe, it, expect, afterAll } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import pg from "pg";
import { tokenAllows, LEGACY_FULL_SCOPE } from "@/domain/scopes";

const SCRATCH = `hexprocure_mig0014_${process.pid}_${Math.random().toString(36).slice(2, 8)}`;

function urlFor(database: string) {
  const u = new URL(process.env.DATABASE_URL!);
  u.pathname = `/${database}`;
  return u.toString();
}

const sqlFile = (name: string) => readFileSync(`drizzle/${name}`, "utf8");
const before = () => readdirSync("drizzle").filter((f) => f.endsWith(".sql") && f < "0014").sort();

const admin = new pg.Client({ connectionString: process.env.DATABASE_URL });
let scratch: pg.Client | null = null;

afterAll(async () => {
  await scratch?.end();
  await admin.query(`DROP DATABASE IF EXISTS ${SCRATCH} WITH (FORCE)`);
  await admin.end();
}, 120_000);

describe("migration 0014 on a database with existing tokens", () => {
  it("turns a pre-scopes token into a legacy:full user token with unchanged access", async () => {
    await admin.connect();
    await admin.query(`CREATE DATABASE ${SCRATCH}`);
    scratch = new pg.Client({ connectionString: urlFor(SCRATCH) });
    await scratch.connect();

    for (const file of before()) await scratch.query(sqlFile(file));
    const { rows: [user] } = await scratch.query(
      `INSERT INTO users (name, email, role) VALUES ('Old Admin', 'old@hex.test', 'ADMIN') RETURNING id`,
    );
    await scratch.query(`INSERT INTO api_tokens (name, token_hash, user_id) VALUES ('cron', 'hash-old', $1)`, [user.id]);
    await scratch.query(`INSERT INTO api_tokens (name, token_hash, user_id, revoked_at) VALUES ('dead', 'hash-dead', $1, now())`, [user.id]);

    await scratch.query(sqlFile("0014_api_token_scopes.sql"));

    const { rows } = await scratch.query(
      `SELECT name, scopes, kind, agent_label, auto_approve_limit_minor, created_by FROM api_tokens ORDER BY name`,
    );
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(row).toMatchObject({ scopes: [LEGACY_FULL_SCOPE], kind: "user", agent_label: null, auto_approve_limit_minor: null });
      expect(tokenAllows(row.scopes, "POST", "/approvals/x/decide")).toBe(true);
      expect(tokenAllows(row.scopes, "GET", "/auth/tokens")).toBe(true);
    }

    await scratch.query(`INSERT INTO api_tokens (name, token_hash, user_id) VALUES ('new-raw', 'hash-new', $1)`, [user.id]);
    const { rows: [fresh] } = await scratch.query(`SELECT scopes FROM api_tokens WHERE name = 'new-raw'`);
    expect(fresh.scopes).toEqual([]);
  }, 60_000);
});
