import { describe, it, expect, afterAll } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import pg from "pg";

const SCRATCH = `hexprocure_mig0032_${process.pid}_${Math.random().toString(36).slice(2, 8)}`;

function urlFor(database: string) {
  const u = new URL(process.env.DATABASE_URL!);
  u.pathname = `/${database}`;
  return u.toString();
}

const sqlFile = (name: string) => readFileSync(`drizzle/${name}`, "utf8");
const before = () => readdirSync("drizzle").filter((f) => f.endsWith(".sql") && f < "0032").sort();
const migration = () => readdirSync("drizzle").filter((f) => f.startsWith("0032_") && f.endsWith(".sql"));

const admin = new pg.Client({ connectionString: process.env.DATABASE_URL });
let scratch: pg.Client | null = null;

afterAll(async () => {
  await scratch?.end();
  await admin.query(`DROP DATABASE IF EXISTS ${SCRATCH} WITH (FORCE)`);
  await admin.end();
}, 120_000);

const insertLine = (taxCategory?: string) =>
  scratch!.query(
    `INSERT INTO invoice_lines (invoice_id, quantity, unit_price_minor${taxCategory === undefined ? "" : ", tax_category"})
     VALUES (gen_random_uuid(), 1, 100${taxCategory === undefined ? "" : `, '${taxCategory}'`})`,
  );

const insertAttachment = (check?: string) =>
  scratch!.query(
    `INSERT INTO attachments (entity_type, entity_id, filename, mime_type, size_bytes, storage_key${check === undefined ? "" : ", einvoice_check"})
     VALUES ('invoice', gen_random_uuid(), 'a.xml', 'application/xml', 1, 'k'${check === undefined ? "" : `, '${check}'::jsonb`})`,
  );

describe("migration 0032 on a database with existing rows", () => {
  it("an old line and an old attachment read null in both new columns", async () => {
    await admin.connect();
    await admin.query(`CREATE DATABASE ${SCRATCH}`);
    scratch = new pg.Client({ connectionString: urlFor(SCRATCH) });
    await scratch.connect();

    for (const file of before()) await scratch.query(sqlFile(file));
    // Foreign keys are not what this test is about; the rows only have to exist before the migration.
    await scratch.query(`SET session_replication_role = replica`);
    await insertLine();
    await insertAttachment();

    expect(migration()).toHaveLength(1);
    await scratch.query(sqlFile(migration()[0]));

    const line = await scratch.query(`SELECT tax_category FROM invoice_lines`);
    const att = await scratch.query(`SELECT einvoice_check FROM attachments`);
    expect(line.rows).toEqual([{ tax_category: null }]);
    expect(att.rows).toEqual([{ einvoice_check: null }]);
  }, 120_000);

  it("saves a line with tax category S and every other listed code", async () => {
    for (const code of ["S", "Z", "E", "AE", "K", "G", "O", "L", "M", "B"]) await insertLine(code);
    const { rows } = await scratch!.query(`SELECT count(*)::int AS n FROM invoice_lines WHERE tax_category IS NOT NULL`);
    expect(rows[0].n).toBe(10);
  });

  it("refuses tax category X by the check constraint", async () => {
    await expect(insertLine("X")).rejects.toMatchObject({ code: "23514", constraint: "invoice_lines_tax_category_check" });
    await expect(insertLine("s")).rejects.toMatchObject({ constraint: "invoice_lines_tax_category_check" });
  });

  it("stores and returns a JSON object in the attachment column", async () => {
    const value = { rulesRun: 3, failed: [{ id: "BR-01", count: 2 }] };
    await insertAttachment(JSON.stringify(value));
    const { rows } = await scratch!.query(`SELECT einvoice_check FROM attachments WHERE einvoice_check IS NOT NULL`);
    expect(rows[0].einvoice_check).toEqual(value);
  });
});
