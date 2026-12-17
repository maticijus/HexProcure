import { describe, it, expect, afterAll } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import pg from "pg";

const SCRATCH = `hexprocure_mig0023_${process.pid}_${Math.random().toString(36).slice(2, 8)}`;

function urlFor(database: string) {
  const u = new URL(process.env.DATABASE_URL!);
  u.pathname = `/${database}`;
  return u.toString();
}

const sqlFile = (name: string) => readFileSync(`drizzle/${name}`, "utf8");
const before = () => readdirSync("drizzle").filter((f) => f.endsWith(".sql") && f < "0023").sort();
const MIGRATION = "0023_invoice_tax.sql";

const admin = new pg.Client({ connectionString: process.env.DATABASE_URL });
let scratch: pg.Client | null = null;

afterAll(async () => {
  await scratch?.end();
  await admin.query(`DROP DATABASE IF EXISTS ${SCRATCH} WITH (FORCE)`);
  await admin.end();
}, 120_000);

describe("migration 0023 on a database with existing invoices", () => {
  it("existing rows read back with a null rate after migration 0023", async () => {
    await admin.connect();
    await admin.query(`CREATE DATABASE ${SCRATCH}`);
    scratch = new pg.Client({ connectionString: urlFor(SCRATCH) });
    await scratch.connect();

    for (const file of before()) await scratch.query(sqlFile(file));
    // Foreign keys are not what this test is about; the rows only have to exist before the migration.
    await scratch.query(`SET session_replication_role = replica`);
    const { rows: [inv] } = await scratch.query(
      `INSERT INTO invoices (supplier_id, purchase_order_id, number)
       VALUES (gen_random_uuid(), gen_random_uuid(), 'OLD-1') RETURNING id`,
    );
    await scratch.query(
      `INSERT INTO invoice_lines (invoice_id, quantity, unit_price_minor) VALUES ($1, 2, 500)`,
      [inv.id],
    );

    await scratch.query(sqlFile(MIGRATION));

    const { rows: lines } = await scratch.query(`SELECT quantity, unit_price_minor, tax_rate_bps FROM invoice_lines`);
    expect(lines).toEqual([{ quantity: 2, unit_price_minor: 500, tax_rate_bps: null }]);
    const { rows: invs } = await scratch.query(`SELECT number, stated_tax_minor FROM invoices`);
    expect(invs).toEqual([{ number: "OLD-1", stated_tax_minor: null }]);
  }, 120_000);

  it("the checks accept the bounds and reject out-of-range values", async () => {
    const q = (text: string, values: unknown[] = []) => scratch!.query(text, values);
    const { rows: [inv] } = await q(`SELECT id FROM invoices LIMIT 1`);
    const addLine = (rate: number | null) =>
      q(`INSERT INTO invoice_lines (invoice_id, quantity, unit_price_minor, tax_rate_bps) VALUES ($1, 1, 1, $2)`, [inv.id, rate]);
    await addLine(0);
    await addLine(10000);
    await addLine(null);
    await expect(addLine(-1)).rejects.toMatchObject({ code: "23514" });
    await expect(addLine(10001)).rejects.toMatchObject({ code: "23514" });
    await q(`UPDATE invoices SET stated_tax_minor = 0`);
    await expect(q(`UPDATE invoices SET stated_tax_minor = -1`)).rejects.toMatchObject({ code: "23514" });
  });

  it("starts with a bounded lock wait so a busy table cannot stall a deploy", () => {
    expect(sqlFile(MIGRATION).trimStart().startsWith("SET LOCAL lock_timeout = '5s';")).toBe(true);
  });
});
