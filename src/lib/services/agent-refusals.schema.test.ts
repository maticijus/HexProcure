import { describe, it, expect, afterAll } from "vitest";
import { getTableColumns } from "drizzle-orm";
import { getTableConfig } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { db, pool } from "@/lib/db";
import { agentRefusals } from "@/lib/db/schema";

const COLUMNS = ["code", "count", "day", "first_at", "last_at", "last_entity_id", "method", "route", "status", "token_id"];

afterAll(async () => {
  await pool.end();
});

describe("agent_refusals table", () => {
  it("holds these columns and no other, in the schema and in the database", async () => {
    expect(Object.values(getTableColumns(agentRefusals)).map((c) => c.name).sort()).toEqual(COLUMNS);
    const { rows } = await db.execute<{ column_name: string }>(
      sql`SELECT column_name FROM information_schema.columns WHERE table_name = 'agent_refusals'`,
    );
    expect(rows.map((r) => r.column_name).sort()).toEqual(COLUMNS);
  });

  it("is keyed by token, day, method, route, status and code, and goes with its token", () => {
    const config = getTableConfig(agentRefusals);
    expect(config.primaryKeys[0].columns.map((c) => c.name)).toEqual(["token_id", "day", "method", "route", "status", "code"]);
    expect(config.foreignKeys[0].onDelete).toBe("cascade");
  });
});
