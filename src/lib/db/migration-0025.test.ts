import { describe, it, expect, afterAll } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import pg from "pg";

const SCRATCH = `hexprocure_mig0025_${process.pid}_${Math.random().toString(36).slice(2, 8)}`;

function urlFor(database: string) {
  const u = new URL(process.env.DATABASE_URL!);
  u.pathname = `/${database}`;
  return u.toString();
}

const sqlFile = (name: string) => readFileSync(`drizzle/${name}`, "utf8");
const before = () => readdirSync("drizzle").filter((f) => f.endsWith(".sql") && f < "0025").sort();
const MIGRATION = "0025_invoice_payment.sql";

const admin = new pg.Client({ connectionString: process.env.DATABASE_URL });
let scratch: pg.Client | null = null;

afterAll(async () => {
  await scratch?.end();
  await admin.query(`DROP DATABASE IF EXISTS ${SCRATCH} WITH (FORCE)`);
  await admin.end();
}, 120_000);

describe("migration 0025 on a database with existing invoices", () => {
  it("existing invoices read back UNPAID with null dates after migration 0025", async () => {
    await admin.connect();
    await admin.query(`CREATE DATABASE ${SCRATCH}`);
    scratch = new pg.Client({ connectionString: urlFor(SCRATCH) });
    await scratch.connect();

    for (const file of before()) await scratch.query(sqlFile(file));
    // Foreign keys are not what this test is about; the rows only have to exist before the migration.
    await scratch.query(`SET session_replication_role = replica`);
    for (const status of ["PENDING", "APPROVED"]) {
      await scratch.query(
        `INSERT INTO invoices (supplier_id, purchase_order_id, number, status)
         VALUES (gen_random_uuid(), gen_random_uuid(), $1, $2::invoice_status)`,
        [`OLD-${status}`, status],
      );
    }

    await scratch.query(sqlFile(MIGRATION));

    const { rows } = await scratch.query(
      `SELECT number, status, payment_status, issue_date, due_date, payment_terms_days, paid_on FROM invoices ORDER BY number`,
    );
    expect(rows).toEqual([
      { number: "OLD-APPROVED", status: "APPROVED", payment_status: "UNPAID", issue_date: null, due_date: null, payment_terms_days: null, paid_on: null },
      { number: "OLD-PENDING", status: "PENDING", payment_status: "UNPAID", issue_date: null, due_date: null, payment_terms_days: null, paid_on: null },
    ]);
  }, 120_000);

  it("the checks accept the bounds and reject terms out of range or a paid date that disagrees with the status", async () => {
    const q = (text: string, values: unknown[] = []) => scratch!.query(text, values);
    const terms = (days: number | null) => q(`UPDATE invoices SET payment_terms_days = $1`, [days]);
    await terms(0);
    await terms(365);
    await terms(null);
    await expect(terms(-1)).rejects.toMatchObject({ code: "23514" });
    await expect(terms(366)).rejects.toMatchObject({ code: "23514" });
    await q(`UPDATE invoices SET payment_status = 'PAID', paid_on = '2026-12-01'`);
    await q(`UPDATE invoices SET payment_status = 'UNPAID', paid_on = NULL`);
    await expect(q(`UPDATE invoices SET paid_on = '2026-12-01'`)).rejects.toMatchObject({ code: "23514" });
    await expect(q(`UPDATE invoices SET payment_status = 'PAID'`)).rejects.toMatchObject({ code: "23514" });
  });

  it("starts with a bounded lock wait so a busy table cannot stall a deploy", () => {
    expect(sqlFile(MIGRATION).trimStart().startsWith("SET LOCAL lock_timeout = '5s';")).toBe(true);
  });

  it("leaves the auth_tokens table to migration 0024", () => {
    expect(sqlFile(MIGRATION)).not.toContain("auth_tokens");
  });
});
