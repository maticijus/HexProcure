import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { pool } from "@/lib/db";
import { seedOrg, truncateAll } from "@/lib/testing/seed";
import { createApiToken } from "@/lib/services/api-tokens";
import { runWithToken } from "@/lib/services/actor-context";
import { RFQ_SENDS_PER_DAY } from "@/domain/sourcing";
import { createRfq, sendRfq } from "./index";

beforeEach(truncateAll);
afterAll(() => pool.end());

async function agent() {
  const org = await seedOrg();
  const token = await createApiToken({
    name: "agent", userId: org.manager.id, kind: "agent", agentLabel: "Bot",
    scopes: ["sourcing:write", "sourcing:send"],
    autoApprove: { limitMinor: 10_000, dailyLimitMinor: 20_000, currency: "EUR" },
  });
  const draft = () =>
    createRfq(
      { title: "T", description: null, currency: "EUR", dueDate: null, costCenterId: null, lines: [{ description: "x", quantity: 1, unit: null }], supplierIds: [org.supplier.id] },
      org.manager.id,
    );
  const asToken = <T>(fn: () => Promise<T>) => runWithToken({ id: token.id, kind: "agent", label: "Bot" }, fn);
  return { org, token, draft, asToken };
}

describe("an RFQ sent by a token", () => {
  it("carries one fixed line naming the automated assistant and the owner", async () => {
    const a = await agent();
    const sent: string[] = [];
    const rfq = await a.draft();
    await a.asToken(() => sendRfq(rfq.id, a.org.manager.id, async (m) => void sent.push(m.text)));
    expect(sent[0]).toContain(`Prepared by an automated assistant on behalf of ${a.org.manager.name}.`);
  });

  it("does not carry that line when a person sends", async () => {
    const org = await seedOrg();
    const rfq = await createRfq(
      { title: "T", description: null, currency: "EUR", dueDate: null, costCenterId: null, lines: [{ description: "x", quantity: 1, unit: null }], supplierIds: [org.supplier.id] },
      org.manager.id,
    );
    const sent: string[] = [];
    await runWithToken(null, () => sendRfq(rfq.id, org.manager.id, async (m) => void sent.push(m.text)));
    expect(sent[0]).not.toMatch(/automated assistant/i);
  });

  it("is limited to RFQ_SENDS_PER_DAY per token per rolling 24 hours", async () => {
    const a = await agent();
    expect(RFQ_SENDS_PER_DAY).toBe(10);
    for (let i = 0; i < RFQ_SENDS_PER_DAY; i++) {
      const rfq = await a.draft();
      await a.asToken(() => sendRfq(rfq.id, a.org.manager.id, null));
    }
    const extra = await a.draft();
    await expect(a.asToken(() => sendRfq(extra.id, a.org.manager.id, null))).rejects.toMatchObject({ code: "RATE_LIMITED", message: expect.stringMatching(/10/) });
    // a person is not limited, and the refused RFQ is still a draft
    await expect(runWithToken(null, () => sendRfq(extra.id, a.org.manager.id, null))).resolves.toMatchObject({ status: "SENT" });
  });
});
