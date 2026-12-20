import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { eq } from "drizzle-orm";
import { db, pool } from "@/lib/db";
import { approvals, requisitions, users } from "@/lib/db/schema";
import { seedOrg, createRequisitionWithLine, truncateAll } from "@/lib/testing/seed";
import { apiRequest, idParams } from "@/lib/testing/api";
import { startSession } from "@/lib/services/sessions";
import { SESSION_COOKIE } from "@/lib/auth";
import { submitRequisition } from "@/lib/services/p2p";
import { POST as decide } from "./[id]/decide/route";

beforeEach(truncateAll);
afterAll(() => pool.end());

const cookieOf = async (userId: string) => `${SESSION_COOKIE}=${await startSession(userId)}`;

async function setup() {
  const s = await seedOrg();
  const [admin] = await db.insert(users).values({ name: "Ada", email: `ada-${crypto.randomUUID()}@hex.test`, role: "ADMIN" }).returning();
  const req = await createRequisitionWithLine(s.manager.id, s.supplier.id, s.cc.id, 1, 5_000);
  await submitRequisition(req.id, s.manager.id);
  const [approval] = await db.select().from(approvals).where(eq(approvals.requisitionId, req.id));
  return { s, admin, req, approval };
}

describe("POST /approvals/:id/decide person rule", () => {
  it("POST /approvals/:id/decide answers 403 to the requester", async () => {
    const { s, approval, req } = await setup();
    const res = await decide(apiRequest(await cookieOf(s.manager.id), "POST", { decision: "approve" }), idParams(approval.id));
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.error.code).toBe("FORBIDDEN");
    expect(body.error.message).toContain("cannot approve it");
    const [row] = await db.select().from(requisitions).where(eq(requisitions.id, req.id));
    expect(row.status).toBe("SUBMITTED");
  });

  it("answers 200 to an ADMIN who did not request it, and 200 to the requester's reject", async () => {
    const a = await setup();
    const ok = await decide(apiRequest(await cookieOf(a.admin.id), "POST", { decision: "approve" }), idParams(a.approval.id));
    expect(ok.status).toBe(200);
    await truncateAll();
    const b = await setup();
    const rej = await decide(apiRequest(await cookieOf(b.s.manager.id), "POST", { decision: "reject" }), idParams(b.approval.id));
    expect(rej.status).toBe(200);
  });
});
