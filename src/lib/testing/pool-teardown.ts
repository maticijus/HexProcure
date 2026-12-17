import type { Pool } from "pg";

export async function endPoolAndWait(pool: Pool): Promise<void> {
  await pool.end();
}
