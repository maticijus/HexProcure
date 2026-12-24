import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { pool } from "@/lib/db";
import { truncateAll } from "@/lib/testing/seed";
import { buildPurchaseOrderPdf } from "./po-document";
import { approvedPoId } from "./po-document.test-support";

beforeAll(truncateAll);

// Own file, own process: the font must not be loaded yet.
it("loads the font again after a failed load", async () => {
  const { poId } = await approvedPoId();
  const cwd = vi.spyOn(process, "cwd").mockReturnValue("/no-such-folder");
  try {
    await expect(buildPurchaseOrderPdf(poId, true)).rejects.toMatchObject({ code: "ENOENT" });
  } finally {
    cwd.mockRestore();
  }

  expect((await buildPurchaseOrderPdf(poId, true)).subarray(0, 5).toString()).toBe("%PDF-");
});

afterAll(async () => {
  await pool.end();
});
