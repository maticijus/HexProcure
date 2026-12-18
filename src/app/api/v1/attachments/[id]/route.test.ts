import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { SESSION_COOKIE } from "@/lib/auth";
import { pool } from "@/lib/db";
import { uploadAttachment } from "@/lib/services/attachments";
import { startSession } from "@/lib/services/sessions";
import { createRequisitionWithLine, seedOrg, truncateAll } from "@/lib/testing/seed";
import { GET } from "./route";

beforeEach(truncateAll);
afterAll(() => pool.end());

/** Stores a file under `filename` and downloads it in the uploader's session. */
async function download(filename: string) {
  const s = await seedOrg();
  const req = await createRequisitionWithLine(s.requester.id, s.supplier.id, s.cc.id, 1, 100);
  const stored = await uploadAttachment({
    content: Buffer.from("<Invoice/>"),
    filename,
    mimeType: "application/xml",
    entityType: "requisition",
    entityId: req.id,
    actorUserId: s.requester.id,
  });
  return GET(
    new Request("http://x", { headers: { cookie: `${SESSION_COOKIE}=${await startSession(s.requester.id)}` } }),
    { params: Promise.resolve({ id: stored.id }) },
  );
}

describe("GET /api/v1/attachments/:id", () => {
  it("download of a file name with a character above U+00FF answers 200 with filename*", async () => {
    const res = await download("ra\u010dun.xml");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-disposition")).toBe(`attachment; filename="ra_un.xml"; filename*=UTF-8''ra%C4%8Dun.xml`);
  });

  it("a CR LF in a file name never reaches the header", async () => {
    const res = await download("a\r\nset-cookie: x=1.xml");
    expect(res.status).toBe(200);
    const header = res.headers.get("content-disposition");
    expect(header).not.toMatch(/[\r\n]|%0D|%0A/i);
    expect(header).toContain('filename="a__set-cookie: x=1.xml"');
    expect(res.headers.get("set-cookie")).toBeNull();
  });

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
    expect(res.headers.get("content-disposition")).toBe(`attachment; filename="invoice.xml"; filename*=UTF-8''invoice.xml`);
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(await res.text()).toBe("<Invoice/>");
  });
});
