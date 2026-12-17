import { describe, it, expect, afterAll } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import pg from "pg";

const SCRATCH = `hexprocure_mig0027_${process.pid}_${Math.random().toString(36).slice(2, 8)}`;

function urlFor(database: string) {
  const u = new URL(process.env.DATABASE_URL!);
  u.pathname = `/${database}`;
  return u.toString();
}

const sqlFile = (name: string) => readFileSync(`drizzle/${name}`, "utf8");
const before = () => readdirSync("drizzle").filter((f) => f.endsWith(".sql") && f < "0027").sort();
const MIGRATION = "0027_credit_notes.sql";

const admin = new pg.Client({ connectionString: process.env.DATABASE_URL });
let scratch: pg.Client | null = null;

afterAll(async () => {
  await scratch?.end();
  await admin.query(`DROP DATABASE IF EXISTS ${SCRATCH} WITH (FORCE)`);
  await admin.end();
}, 120_000);

const insert = (number: string, extra: Record<string, string> = {}) => {
  const columns = ["supplier_id", "number", "currency", ...Object.keys(extra)];
  const values = ["gen_random_uuid()", `'${number}'`, "'EUR'", ...Object.values(extra)];
  return scratch!.query(`INSERT INTO invoices (${columns.join(",")}) VALUES (${values.join(",")})`);
};

describe("migration 0027 on a database with existing invoices", () => {
  it("existing invoices read back as kind INVOICE after migration 0027", async () => {
    await admin.connect();
    await admin.query(`CREATE DATABASE ${SCRATCH}`);
    scratch = new pg.Client({ connectionString: urlFor(SCRATCH) });
    await scratch.connect();

    for (const file of before()) await scratch.query(sqlFile(file));
    // Foreign keys are not what this test is about; the rows only have to exist before the migration.
    await scratch.query(`SET session_replication_role = replica`);
    await insert("OLD-1", { status: "'APPROVED'" });
    await insert("OLD-2");

    await scratch.query(sqlFile(MIGRATION));

    const { rows } = await scratch.query(`SELECT number, kind, credited_invoice_id FROM invoices ORDER BY number`);
    expect(rows).toEqual([
      { number: "OLD-1", kind: "INVOICE", credited_invoice_id: null },
      { number: "OLD-2", kind: "INVOICE", credited_invoice_id: null },
    ]);
  }, 120_000);

  it("requires a credited invoice exactly on a credit note", async () => {
    const refused = { code: "23514", constraint: "invoices_credit_reference_check" };
    await expect(insert("CN-1", { kind: "'CREDIT_NOTE'" })).rejects.toMatchObject(refused);
    await expect(insert("INV-1", { credited_invoice_id: "gen_random_uuid()" })).rejects.toMatchObject(refused);
  });

  it("never lets a credit note be anything but UNPAID", async () => {
    await expect(
      insert("CN-2", { kind: "'CREDIT_NOTE'", credited_invoice_id: "gen_random_uuid()", payment_status: "'PAID'", paid_on: "'2026-01-01'" }),
    ).rejects.toMatchObject({ code: "23514", constraint: "invoices_credit_note_unpaid_check" });
  });

  it("starts with a bounded lock wait so a busy table cannot stall a deploy", () => {
    expect(sqlFile(MIGRATION).trimStart().startsWith("SET LOCAL lock_timeout = '5s';")).toBe(true);
  });
});
