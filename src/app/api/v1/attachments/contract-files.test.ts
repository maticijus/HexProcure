import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { pool } from "@/lib/db";
import { SESSION_COOKIE } from "@/lib/auth";
import { startSession } from "@/lib/services/sessions";
import { apiRequest, idParams, sessionCookie } from "@/lib/testing/api";
import { seedOrg, truncateAll } from "@/lib/testing/seed";
import { setFileStoreForTesting, uploadAttachment } from "@/lib/services/attachments";
import { createContract } from "@/lib/services/contracts";
import type { FileStore } from "@/lib/storage/file-store";
import { GET as list } from "./route";
import { GET as download, DELETE as remove } from "./[id]/route";
import { GET as entities } from "../meta/entities/route";

const files = new Map<string, Buffer>();
const store: FileStore = {
  async put(c) { const k = crypto.randomUUID(); files.set(k, c); return k; },
  async get(k) { return files.get(k)!; },
  async delete(k) { files.delete(k); },
};

let attachmentId: string;
let ownerCookie: string;
beforeEach(async () => {
  setFileStoreForTesting(store);
  files.clear();
  await truncateAll();
  const org = await seedOrg();
  const c = await createContract(
    {
      supplierId: org.supplier.id, title: "Secret deal", type: "NDA", startDate: "2026-01-01", endDate: null, noticePeriodDays: null,
      autoRenew: false, renewalTermMonths: null, totalValueMinor: null, currency: "EUR", ownerUserId: org.requester.id,
      costCenterId: null, notes: null,
    },
    org.finance.id,
  );
  const att = await uploadAttachment({
    content: Buffer.from("%PDF-1.4"), filename: "secret-terms.pdf", mimeType: "application/pdf", entityType: "contract", entityId: c.id, actorUserId: org.finance.id,
  });
  attachmentId = att.id;
  ownerCookie = `${SESSION_COOKIE}=${await startSession(org.requester.id)}`;
});
afterAll(async () => {
  await pool.end();
});

describe("contract documents over the API", () => {
  it("hides, refuses and protects for roles that are neither ADMIN, FINANCE nor the owner", async () => {
    for (const role of ["REQUESTER", "MANAGER"] as const) {
      const cookie = await sessionCookie(role);
      const listed = await (await list(apiRequest(cookie))).json();
      expect(JSON.stringify(listed)).not.toContain("secret-terms.pdf");
      expect((await download(apiRequest(cookie), idParams(attachmentId))).status).toBe(403);
      expect((await remove(apiRequest(cookie, "DELETE"), idParams(attachmentId))).status).toBe(403);
      const meta = await (await entities(apiRequest(cookie, "GET", undefined, "http://x/api/v1/meta/entities?type=contract"))).json();
      expect(JSON.stringify(meta)).not.toContain("Secret deal");
    }
  });

  it("serves the contract owner whatever the role", async () => {
    expect(JSON.stringify(await (await list(apiRequest(ownerCookie))).json())).toContain("secret-terms.pdf");
    expect((await download(apiRequest(ownerCookie), idParams(attachmentId))).status).toBe(200);
    const meta = await (await entities(apiRequest(ownerCookie, "GET", undefined, "http://x/api/v1/meta/entities?type=contract"))).json();
    expect(JSON.stringify(meta)).toContain("Secret deal");
  });

  it("serves ADMIN and FINANCE", async () => {
    for (const role of ["ADMIN", "FINANCE"] as const) {
      const cookie = await sessionCookie(role);
      expect(JSON.stringify(await (await list(apiRequest(cookie))).json())).toContain("secret-terms.pdf");
      expect((await download(apiRequest(cookie), idParams(attachmentId))).status).toBe(200);
      const meta = await (await entities(apiRequest(cookie, "GET", undefined, "http://x/api/v1/meta/entities?type=contract"))).json();
      expect(JSON.stringify(meta)).toContain("Secret deal");
    }
  });
});
