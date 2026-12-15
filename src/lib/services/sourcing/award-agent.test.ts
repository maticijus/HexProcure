import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { and, eq } from "drizzle-orm";
import { db, pool } from "@/lib/db";
import { auditEvents } from "@/lib/db/schema";
import { seedOrg, truncateAll } from "@/lib/testing/seed";
import { createApiToken } from "@/lib/services/api-tokens";
import { runWithToken } from "@/lib/services/actor-context";
import { agentPriceLabels } from "@/lib/services/requisition-attribution";
import { awardRfq, createRfq, recordQuote, sendRfq } from "./index";

beforeEach(truncateAll);
afterAll(() => pool.end());

async function sentRfq() {
  const org = await seedOrg();
  const token = await createApiToken({ name: "a", userId: org.manager.id, kind: "agent", agentLabel: "Bot", scopes: ["sourcing:write"] });
  const rfq = await createRfq(
    { title: "T", description: null, currency: "EUR", dueDate: null, costCenterId: org.cc.id, lines: [{ description: "x", quantity: 1, unit: null }], supplierIds: [org.supplier.id] },
    org.manager.id,
  );
  await sendRfq(rfq.id, org.manager.id, null);
  const lines = (await (await import("./index")).getRfq(rfq.id)).lines;
  const bot = { id: token.id, kind: "agent", label: "Bot" };
  const record = (asAgent: boolean) =>
    runWithToken(asAgent ? bot : null, () => recordQuote(rfq.id, org.supplier.id, { validUntil: null, leadTimeDays: null, notes: null, prices: [{ rfqLineId: lines[0].id, unitPriceMinor: 100 }] }, org.manager.id));
  return { org, token, rfq, record, bot };
}

const created = (reqId: string) =>
  db.select().from(auditEvents).where(and(eq(auditEvents.entityType, "requisition"), eq(auditEvents.entityId, reqId), eq(auditEvents.action, "CREATED")));

describe("a requisition awarded from a quote an agent priced", () => {
  it("records who entered the prices and who awarded in its CREATED audit row", async () => {
    const s = await sentRfq();
    const quote = await s.record(true);
    const { requisitionId } = await runWithToken(null, () => awardRfq(s.rfq.id, quote.quoteId, s.org.manager.id));
    const [row] = await created(requisitionId);
    expect(row.payload).toMatchObject({ fromRfq: s.rfq.number, quoteEnteredByAgent: "Bot", awardedByAgent: null });
    expect((await agentPriceLabels([requisitionId])).get(requisitionId)).toBe("Bot");
  });

  it("names the awarding agent when a token awarded", async () => {
    const s = await sentRfq();
    const quote = await s.record(false);
    const { requisitionId } = await runWithToken(s.bot, () => awardRfq(s.rfq.id, quote.quoteId, s.org.manager.id));
    const [row] = await created(requisitionId);
    expect(row.payload).toMatchObject({ quoteEnteredByAgent: null, awardedByAgent: "Bot" });
    expect((await agentPriceLabels([requisitionId])).size).toBe(0);
  });
});
