import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { eq } from "drizzle-orm";
import { db, pool } from "@/lib/db";
import { approvals, requisitions, users } from "@/lib/db/schema";
import { seedOrg, createRequisitionWithLine, truncateAll } from "@/lib/testing/seed";
import { apiRequest, bearerRequest, idParams } from "@/lib/testing/api";
import { legacyToken } from "@/lib/testing/tokens";
import { createApiToken } from "@/lib/services/api-tokens";
import { startSession } from "@/lib/services/sessions";
import { SESSION_COOKIE } from "@/lib/auth";
import { submitRequisition } from "@/lib/services/p2p/requisitions";
import { POST as decide } from "./route";

beforeEach(truncateAll);
afterAll(() => pool.end());

async function setup() {
  const s = await seedOrg();
  const [admin] = await db.insert(users).values({ name: "Ada", email: `ada-${crypto.randomUUID()}@hex.test`, role: "ADMIN" }).returning();
  const req = await createRequisitionWithLine(s.requester.id, s.supplier.id, s.cc.id, 1, 5_000);
  await submitRequisition(req.id, s.requester.id);
  const [approval] = await db.select().from(approvals).where(eq(approvals.requisitionId, req.id));
  return { s, admin, req, approval };
}

describe("POST /approvals/:id/decide", () => {
  it("every API token is refused on decide, legacy:full included, and the approval stays undecided", async () => {
    const { admin, req, approval } = await setup();
    const tokens = [
      (await legacyToken(admin.id)).plaintext,
      (await createApiToken({ name: "scoped", userId: admin.id, scopes: ["requisitions:write", "requisitions:read"] })).plaintext,
    ];
    for (const t of tokens) {
      for (const decision of ["approve", "reject"]) {
        const res = await decide(bearerRequest(t, "POST", { decision }), idParams(approval.id));
        expect(res.status).toBe(403);
        expect((await res.json()).error.code).toBe("FORBIDDEN");
      }
    }
    const [step] = await db.select().from(approvals).where(eq(approvals.id, approval.id));
    expect(step.decision).toBeNull();
    const [row] = await db.select().from(requisitions).where(eq(requisitions.id, req.id));
    expect(row.status).toBe("SUBMITTED");
  });

  it("a malformed approval id answers 400", async () => {
    const { admin } = await setup();
    const cookie = `${SESSION_COOKIE}=${await startSession(admin.id)}`;
    const res = await decide(apiRequest(cookie, "POST", { decision: "approve" }), idParams("not-a-uuid"));
    expect(res.status).toBe(400);
    expect((await res.json()).error.code).toBe("VALIDATION");
  });
});
