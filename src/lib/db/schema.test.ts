import { describe, it, expect } from "vitest";
import pg from "pg";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import { is } from "drizzle-orm";
import * as schema from "./schema";

describe("schema.ts matches the migrated database", () => {
  it("every index in the migrated database that backs no constraint is declared in schema.ts", async () => {
    const declared = new Set<string>();
    for (const value of Object.values(schema)) {
      if (is(value, PgTable)) {
        for (const idx of getTableConfig(value).indexes) {
          if (idx.config.name) declared.add(idx.config.name);
        }
      }
    }

    const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
    await client.connect();
    try {
      const { rows } = await client.query<{ name: string }>(
        `SELECT i.relname AS name
           FROM pg_index x
           JOIN pg_class i ON i.oid = x.indexrelid
           JOIN pg_namespace n ON n.oid = i.relnamespace
          WHERE n.nspname = 'public'
            AND NOT EXISTS (SELECT 1 FROM pg_constraint c WHERE c.conindid = x.indexrelid)
          ORDER BY 1`,
      );
      const undeclared = rows.map((r) => r.name).filter((n) => !declared.has(n));
      expect(undeclared).toEqual([]);
    } finally {
      await client.end();
    }
  });
});
