import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { eq, sql } from "drizzle-orm";
import pg from "pg";
import { db, pool } from "@/lib/db";
import { approvals, auditEvents, requisitions, users } from "@/lib/db/schema";
import { seedOrg, createRequisitionWithLine, truncateAll } from "@/lib/testing/seed";
import { submitRequisition, decideApproval } from "@/lib/services/p2p";

beforeEach(truncateAll);
afterAll(() => pool.end());

const SENTENCE = "The person who requested a requisition cannot approve it";

async function addUser(role: "MANAGER" | "ADMIN", name: string) {
  const [u] = await db.insert(users).values({ name, email: `${name}-${crypto.randomUUID()}@hex.test`, role }).returning();
  return u;
}

/** A manager requests and submits; one MANAGER step is waiting. */
async function managerRequest() {
  const s = await seedOrg();
  const req = await createRequisitionWithLine(s.manager.id, s.supplier.id, s.cc.id, 1, 5_000);
  await submitRequisition(req.id, s.manager.id);
  const [approval] = await db.select().from(approvals).where(eq(approvals.requisitionId, req.id));
  return { s, req, approval };
}

const refusal = (p: Promise<unknown>) => p.then(() => null, (e: Error & { code?: string }) => e);

describe("requisition person rule", () => {
  it("the requester cannot approve their own requisition", async () => {
    const { s, req, approval } = await managerRequest();
    await addUser("MANAGER", "second");
    const err = await refusal(decideApproval(approval.id, s.manager.id, "approve"));
    expect(err).toMatchObject({ code: "FORBIDDEN", message: SENTENCE });
    const [row] = await db.select().from(requisitions).where(eq(requisitions.id, req.id));
    expect(row.status).toBe("SUBMITTED");
    const [after] = await db.select().from(approvals).where(eq(approvals.id, approval.id));
    expect(after.decision).toBeNull();
    const refused = await db.select().from(auditEvents).where(eq(auditEvents.entityId, req.id));
    expect(refused.map((a) => a.action)).not.toContain("APPROVED");
  });

  it("another holder of the role can approve it", async () => {
    const { req, approval } = await managerRequest();
    const other = await addUser("MANAGER", "second");
    await expect(decideApproval(approval.id, other.id, "approve")).resolves.toEqual({ requisitionStatus: "APPROVED" });
    const [row] = await db.select().from(requisitions).where(eq(requisitions.id, req.id));
    expect(row.status).toBe("APPROVED");
  });

  it("an ADMIN who requested it cannot approve it", async () => {
    const s = await seedOrg();
    const admin = await addUser("ADMIN", "ada");
    const req = await createRequisitionWithLine(admin.id, s.supplier.id, s.cc.id, 1, 5_000);
    await submitRequisition(req.id, admin.id);
    const [approval] = await db.select().from(approvals).where(eq(approvals.requisitionId, req.id));
    const err = await refusal(decideApproval(approval.id, admin.id, "approve"));
    expect(err).toMatchObject({ code: "FORBIDDEN" });
    expect(err!.message.startsWith(SENTENCE)).toBe(true);
  });

  it("the requester can still reject their own requisition", async () => {
    const { s, req, approval } = await managerRequest();
    await expect(decideApproval(approval.id, s.manager.id, "reject", "changed my mind")).resolves.toEqual({ requisitionStatus: "REJECTED" });
    const [row] = await db.select().from(requisitions).where(eq(requisitions.id, req.id));
    expect(row.status).toBe("REJECTED");
  });

  it("the refusal names the missing role when nobody else can approve", async () => {
    const { s, approval } = await managerRequest();
    const err = await refusal(decideApproval(approval.id, s.manager.id, "approve"));
    expect(err!.message).toBe(`${SENTENCE}. No other active user holds the role MANAGER or ADMIN: add one to approve this requisition`);
  });

  it("a deactivated holder of the role does not count as another approver", async () => {
    const { s, approval } = await managerRequest();
    const gone = await addUser("MANAGER", "gone");
    await db.update(users).set({ deactivatedAt: new Date() }).where(eq(users.id, gone.id));
    const err = await refusal(decideApproval(approval.id, s.manager.id, "approve"));
    expect(err!.message).toContain("No other active user holds the role MANAGER or ADMIN");
  });

  it("a wrong role is still refused with the role sentence", async () => {
    const { s, approval } = await managerRequest();
    const err = await refusal(decideApproval(approval.id, s.finance.id, "approve"));
    expect(err).toMatchObject({ code: "FORBIDDEN", message: "Requires MANAGER role" });
  });
});

const waiting = async () =>
  (
    await db.execute(sql`
      SELECT count(*)::int AS n FROM pg_locks l JOIN pg_stat_activity a ON a.pid = l.pid
      WHERE NOT l.granted AND a.datname = current_database()`)
  ).rows[0].n as number;

describe("a wrong role and the requisition row lock", () => {
  it("is refused while another session holds the requisition row", async () => {
    const { s, req, approval } = await managerRequest();
    const holder = new pg.Client({ connectionString: process.env.DATABASE_URL });
    await holder.connect();
    try {
      await holder.query("BEGIN");
      await holder.query("SELECT id FROM requisitions WHERE id = $1 FOR UPDATE", [req.id]);
      let done = false;
      const decided = refusal(decideApproval(approval.id, s.finance.id, "approve")).finally(() => (done = true));
      while (!done && (await waiting()) < 1);
      const settledUnderTheLock = done;
      await holder.query("ROLLBACK");
      expect(await decided).toMatchObject({ code: "FORBIDDEN", message: "Requires MANAGER role" });
      expect(settledUnderTheLock).toBe(true);
    } finally {
      await holder.end();
    }
  });
});
