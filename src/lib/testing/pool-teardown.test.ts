import { describe, it, expect } from "vitest";
import pg from "pg";
import { endPoolAndWait } from "./pool-teardown";

describe("endPoolAndWait", () => {
  it("endPoolAndWait returns only after every pooled client was removed", async () => {
    const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
    await pool.query("SELECT 1");
    let removed = 0;
    pool.on("remove", () => removed++);
    const clients = pool.totalCount;
    expect(clients).toBeGreaterThan(0);
    await endPoolAndWait(pool);
    expect(removed).toBe(clients);
  });

  it("resolves for a pool that never opened a client", async () => {
    await expect(endPoolAndWait(new pg.Pool({ connectionString: process.env.DATABASE_URL }))).resolves.toBeUndefined();
  });
});
