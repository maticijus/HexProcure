import { describe, it, expect, afterAll } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import pg from "pg";

const SCRATCH = `hexprocure_mig0026_${process.pid}_${Math.random().toString(36).slice(2, 8)}`;

function urlFor(database: string) {
  const u = new URL(process.env.DATABASE_URL!);
  u.pathname = `/${database}`;
  return u.toString();
}

const sqlFile = (name: string) => readFileSync(`drizzle/${name}`, "utf8");
const before = () => readdirSync("drizzle").filter((f) => f.endsWith(".sql") && f < "0026").sort();
const MIGRATION = "0026_invoice_without_po.sql";

const admin = new pg.Client({ connectionString: process.env.DATABASE_URL });
let scratch: pg.Client | null = null;

afterAll(async () => {
  await scratch?.end();
  await admin.query(`DROP DATABASE IF EXISTS ${SCRATCH} WITH (FORCE)`);
  await admin.end();
}, 120_000);

describe("migration 0026 on a database with existing invoices", () => {
  it("existing invoices read back with the currency of their purchase order after migration 0026", async () => {
    await admin.connect();
    await admin.query(`CREATE DATABASE ${SCRATCH}`);
    scratch = new pg.Client({ connectionString: urlFor(SCRATCH) });
    await scratch.connect();

    for (const file of before()) await scratch.query(sqlFile(file));
    // Foreign keys are not what this test is about; the rows only have to exist before the migration.
    await scratch.query(`SET session_replication_role = replica`);
    for (const currency of ["CZK", "EUR"]) {
      const { rows } = await scratch.query(
        `INSERT INTO purchase_orders (supplier_id, cost_center_id, currency)
         VALUES (gen_random_uuid(), gen_random_uuid(), $1) RETURNING id`,
        [currency],
      );
      await scratch.query(
        `INSERT INTO invoices (supplier_id, purchase_order_id, number, status)
         VALUES (gen_random_uuid(), $1, $2, 'APPROVED')`,
        [rows[0].id, `OLD-${currency}`],
      );
    }

    await scratch.query(sqlFile(MIGRATION));

    const { rows } = await scratch.query(`SELECT number, currency FROM invoices ORDER BY number`);
    expect(rows).toEqual([
      { number: "OLD-CZK", currency: "CZK" },
      { number: "OLD-EUR", currency: "EUR" },
    ]);
  }, 120_000);

  it("leaves no default on currency, so an insert without one fails", async () => {
    await expect(
      scratch!.query(`INSERT INTO invoices (supplier_id, number) VALUES (gen_random_uuid(), 'NEW')`),
    ).rejects.toMatchObject({ code: "23502", column: "currency" });
  });

  it("starts with a bounded lock wait so a busy table cannot stall a deploy", () => {
    expect(sqlFile(MIGRATION).trimStart().startsWith("SET LOCAL lock_timeout = '5s';")).toBe(true);
  });
});
