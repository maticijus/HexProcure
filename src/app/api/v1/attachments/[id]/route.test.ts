import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { SESSION_COOKIE } from "@/lib/auth";
import { pool } from "@/lib/db";
import { uploadAttachment } from "@/lib/services/attachments";
import { startSession } from "@/lib/services/sessions";
import { createRequisitionWithLine, seedOrg, truncateAll } from "@/lib/testing/seed";
import { GET } from "./route";

beforeEach(truncateAll);
afterAll(() => pool.end());

describe("GET /api/v1/attachments/:id", () => {
  it("the stored XML downloads as an attachment with nosniff", async () => {
    const s = await seedOrg();
    const req = await createRequisitionWithLine(s.requester.id, s.supplier.id, s.cc.id, 1, 100);
    const stored = await uploadAttachment({
      content: Buffer.from("<Invoice/>"),
      filename: "invoice.xml",
      mimeType: "application/xml",
      entityType: "requisition",
      entityId: req.id,
      actorUserId: s.requester.id,
    });
    const res = await GET(
      new Request("http://x", { headers: { cookie: `${SESSION_COOKIE}=${await startSession(s.requester.id)}` } }),
      { params: Promise.resolve({ id: stored.id }) },
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("content-disposition")).toBe('attachment; filename="invoice.xml"');
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(await res.text()).toBe("<Invoice/>");
  });
});
