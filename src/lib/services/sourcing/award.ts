import { and, asc, eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { quoteLines, quotes, requisitionLines, requisitions, rfqLines, rfqs } from "@/lib/db/schema";
import { awardBlocker, missingLineIds, quoteTotalMinor } from "@/domain/sourcing";
import { assertPickable } from "@/lib/services/master-data/pickable";
import { assertTotalWithinLimit, audit, DomainError, type Tx } from "@/lib/services/p2p/shared";
import { currentTokenAttribution } from "@/lib/services/actor-context";
import { agentEnteredQuotes } from "./reads";
import { assertBuyer, lockRfq } from "./shared";

async function loadAwardable(tx: Tx, rfqId: string, quoteId: string, confirmExpired: boolean) {
  const rfq = await lockRfq(tx, rfqId);
  const [quote] = await tx.select().from(quotes).where(and(eq(quotes.id, quoteId), eq(quotes.rfqId, rfqId)));
  if (rfq.status !== "SENT" && rfq.status !== "CLOSED") {
    throw new DomainError("INVALID_STATE", `Cannot award an RFQ in status ${rfq.status}`);
  }
  if (!quote) throw new DomainError("NOT_FOUND", "Quote not found on this RFQ");
  const lines = await tx.select().from(rfqLines).where(eq(rfqLines.rfqId, rfqId)).orderBy(asc(rfqLines.position));
  const priced = await tx.select().from(quoteLines).where(eq(quoteLines.quoteId, quoteId));
  const prices = Object.fromEntries(priced.map((p) => [p.rfqLineId, p.unitPriceMinor]));
  const blocker = awardBlocker(
    rfq.status,
    { status: quote.status, complete: missingLineIds(lines, prices).length === 0, validUntil: quote.validUntil },
    { today: new Date().toISOString().slice(0, 10), confirmExpired },
  );
  if (blocker) throw new DomainError("INVALID_STATE", blocker);
  return { rfq, quote, lines, prices };
}

/** One transaction under the RFQ row lock: a second or concurrent award sees AWARDED and fails, so exactly one requisition exists. */
export async function awardRfq(
  rfqId: string,
  quoteId: string,
  actorUserId: string,
  opts: { costCenterId?: string; confirmExpired?: boolean } = {},
) {
  return db.transaction(async (tx) => {
    await assertBuyer(tx, actorUserId);
    const { rfq, quote, lines, prices } = await loadAwardable(tx, rfqId, quoteId, opts.confirmExpired === true);
    if (rfq.costCenterId && opts.costCenterId && opts.costCenterId !== rfq.costCenterId) {
      throw new DomainError("VALIDATION", "costCenterId must match the RFQ's cost center");
    }
    const ccId = rfq.costCenterId ?? opts.costCenterId;
    if (!ccId) throw new DomainError("VALIDATION", "A cost center is required to award this RFQ");
    await assertPickable(quote.supplierId, ccId);
    assertTotalWithinLimit(lines.map((l) => ({ quantity: l.quantity, unitPriceMinor: prices[l.id] })));

    const [req] = await tx
      .insert(requisitions)
      .values({ requesterId: rfq.createdBy, supplierId: quote.supplierId, costCenterId: ccId, currency: rfq.currency })
      .returning();
    await tx.insert(requisitionLines).values(
      lines.map((l) => ({
        requisitionId: req.id,
        description: l.unit ? `${l.description} (${l.unit})` : l.description,
        quantity: l.quantity,
        unitPriceMinor: prices[l.id],
        categoryId: rfq.categoryId,
      })),
    );
    const totalMinor = quoteTotalMinor(lines, prices, rfq.currency)!;
    await tx
      .update(rfqs)
      .set({ status: "AWARDED", awardedQuoteId: quoteId, requisitionId: req.id, costCenterId: ccId, updatedAt: new Date() })
      .where(eq(rfqs.id, rfqId));
    await audit(tx, "rfq", rfqId, "AWARDED", actorUserId, { quoteId, supplierId: quote.supplierId, requisitionId: req.id, totalMinor, currency: rfq.currency });
    const quoteEnteredByAgent = (await agentEnteredQuotes(rfqId)).get(quoteId) ?? null;
    const awardedByAgent = currentTokenAttribution()?.label ?? null;
    await audit(tx, "requisition", req.id, "CREATED", actorUserId, { lineCount: lines.length, fromRfq: rfq.number, quoteEnteredByAgent, awardedByAgent });
    return { rfqId, requisitionId: req.id, totalMinor };
  });
}
