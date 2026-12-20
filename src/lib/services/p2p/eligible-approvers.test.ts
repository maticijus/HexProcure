import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { eq } from "drizzle-orm";
import { db, pool } from "@/lib/db";
import { users } from "@/lib/db/schema";
import { seedOrg, truncateAll } from "@/lib/testing/seed";
import { countEligibleApprovers } from "./eligible-approvers";

beforeEach(truncateAll);
afterAll(() => pool.end());

describe("countEligibleApprovers", () => {
  it("counts active holders of the role or ADMIN, minus the excluded ids", async () => {
    const s = await seedOrg();
    const [admin] = await db.insert(users).values({ name: "Ada", email: `ada-${crypto.randomUUID()}@hex.test`, role: "ADMIN" }).returning();
    await db.transaction(async (tx) => {
      expect(await countEligibleApprovers(tx, "MANAGER", [])).toBe(2);
      expect(await countEligibleApprovers(tx, "MANAGER", [s.manager.id])).toBe(1);
      expect(await countEligibleApprovers(tx, "MANAGER", [s.manager.id, admin.id])).toBe(0);
      expect(await countEligibleApprovers(tx, "FINANCE", [])).toBe(2);
    });
    await db.update(users).set({ deactivatedAt: new Date() }).where(eq(users.id, admin.id));
    await db.transaction(async (tx) => {
      expect(await countEligibleApprovers(tx, "MANAGER", [])).toBe(1);
    });
  });
});
