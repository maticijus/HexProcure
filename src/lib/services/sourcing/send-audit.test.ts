import { describe, it, expect, beforeEach, afterAll, vi } from "vitest";
import { pool } from "@/lib/db";
import { seedOrg, truncateAll } from "@/lib/testing/seed";

const state = vi.hoisted(() => ({ failEmailedAudit: false }));

vi.mock("@/lib/services/p2p/shared", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/services/p2p/shared")>();
  return {
    ...original,
    audit: (...args: Parameters<typeof original.audit>) => {
      if (state.failEmailedAudit && args[3] === "EMAILED") throw new Error("audit down");
      return original.audit(...args);
    },
  };
});

import { createRfq, getRfq, sendRfq } from "./index";

beforeEach(truncateAll);
afterAll(() => pool.end());

describe("sendRfq audit failure after mail", () => {
  it("returns the send result with auditWarning instead of failing", async () => {
    const org = await seedOrg();
    const rfq = await createRfq(
      { title: "T", description: null, currency: "EUR", dueDate: null, costCenterId: null, lines: [{ description: "x", quantity: 1, unit: null }], supplierIds: [org.supplier.id] },
      org.requester.id,
    );
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    state.failEmailedAudit = true;
    const sent: string[] = [];
    const result = await sendRfq(rfq.id, org.manager.id, async (m) => void sent.push(m.to[0]));
    state.failEmailedAudit = false;
    expect(result).toMatchObject({ status: "SENT", emailed: ["orders@acme.test"], auditWarning: true });
    expect(sent).toHaveLength(1);
    expect((await getRfq(rfq.id)).status).toBe("SENT");
    expect(spy).toHaveBeenCalledWith(expect.stringContaining(rfq.id), expect.anything());
    spy.mockRestore();
  });
});
