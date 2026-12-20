import { and, eq, isNull, notInArray, or, sql } from "drizzle-orm";
import { users } from "@/lib/db/schema";
import type { Tx } from "./shared";

/** Active users who hold the role of the step or ADMIN and are not in the excluded list. */
export async function countEligibleApprovers(tx: Tx, role: string, excludedIds: string[]) {
  const [row] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(users)
    .where(
      and(
        isNull(users.deactivatedAt),
        or(eq(users.role, role as typeof users.$inferSelect.role), eq(users.role, "ADMIN")),
        excludedIds.length > 0 ? notInArray(users.id, excludedIds) : undefined,
      ),
    );
  return row.n;
}
